// SPDX-License-Identifier: AGPL-3.0-only
// `oproof backup` and `oproof restore` (PRD C-7): a logical, dialect-independent snapshot of the
// whole instance (every table as JSON Lines plus every stored file) in one .tar.gz, and its
// restore into an empty instance on either database. Format: docs/admin-guide.md#backups.
/* eslint-disable @typescript-eslint/no-explicit-any -- tables and rows are read by name at run time */
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Kysely } from 'kysely';
import { product } from '@opensuite/brand';
import { VERSION } from '@opensuite/proof-shared';
import type { Config } from '../../config.js';
import { envKey } from '../../config.js';
import {
  appliedMigrations,
  migrate,
  migrateTo,
  MIGRATIONS,
  type DbHandle,
} from '../../db/index.js';
import type { Storage } from '../files/storage.js';
import { enqueueRender } from '../render/queue.js';
import { ArchiveWriter, readArchive, readLines, readAll, verifyArchive } from './archive.js';
import {
  dropAllTables,
  jsonRow,
  orderedTables,
  readTable,
  schemaInfo,
  tableExists,
  TableWriter,
} from './tables.js';

export const BACKUP_FORMAT = 'oproof-backup';
export const BACKUP_FORMAT_VERSION = 1;

export interface OpsEnv {
  config: Config;
  handle: DbHandle;
  storage: Storage;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  product: string;
  appVersion: string;
  dialect: DbHandle['dialect'];
  migrations: string[];
  createdAt: string;
  renditions: boolean;
  secret: 'included' | 'environment';
  tables: Record<string, number>;
  files: { count: number; bytes: number };
}

export interface BackupResult {
  manifest: BackupManifest;
  warnings: string[];
}

/** Storage keys that are originals (everything else is a regenerable rendition). */
async function originalKeys(db: Kysely<any>): Promise<string[]> {
  const rows = (await db.selectFrom('proof_versions').select('source_key').execute()) as {
    source_key: string;
  }[];
  return rows.map((r) => r.source_key);
}

export async function backup(
  env: OpsEnv,
  out: string,
  opts: { renditions?: boolean } = {},
): Promise<BackupResult> {
  const renditions = opts.renditions !== false;
  const { config, handle, storage } = env;
  const warnings: string[] = [];
  const migrations = await appliedMigrations(handle);
  const tables = orderedTables(await schemaInfo(handle)).filter(
    (t) => renditions || t.name !== 'renditions',
  );
  const writer = new ArchiveWriter(out);
  try {
    const counts: Record<string, number> = {};
    let keys: string[] = [];
    // One snapshot for every table, so rows are consistent while the server keeps running.
    let trx = handle.db.transaction();
    if (handle.dialect === 'postgres') trx = trx.setIsolationLevel('repeatable read');
    let manifest: BackupManifest | null = null;
    await trx.execute(async (tx) => {
      const db = tx as unknown as Kysely<any>;
      for (const t of tables) {
        const r = (await db
          .selectFrom(t.name)
          .select((eb) => eb.fn.countAll().as('n'))
          .executeTakeFirst()) as { n: number | string };
        counts[t.name] = Number(r.n);
      }
      if (renditions) {
        for await (const k of storage.list('')) keys.push(k);
      } else {
        keys = await originalKeys(db);
      }
      keys.sort();
      const sizes = new Map<string, number>();
      for (const k of keys) {
        const s = await storage.stat(k);
        if (s) sizes.set(k, s.size);
        else warnings.push(`Stored file ${k} is missing; it isn't in the backup.`);
      }
      keys = keys.filter((k) => sizes.has(k));
      manifest = {
        format: BACKUP_FORMAT,
        formatVersion: BACKUP_FORMAT_VERSION,
        product: product.name,
        appVersion: VERSION,
        dialect: handle.dialect,
        migrations,
        createdAt: new Date().toISOString(),
        renditions,
        secret: config.secretGenerated ? 'included' : 'environment',
        tables: counts,
        files: { count: keys.length, bytes: [...sizes.values()].reduce((a, b) => a + b, 0) },
      };
      await writer.addBuffer('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
      for (const t of tables) {
        const n = await writer.addLines(
          `db/${t.name}.jsonl`,
          (async function* () {
            for await (const r of readTable(db, t)) yield jsonRow(r);
          })(),
        );
        if (n !== counts[t.name]) throw new Error(`Table ${t.name} changed during the backup`);
      }
    });
    for (const k of keys) {
      const size = (await storage.stat(k))?.size;
      if (size === undefined) {
        warnings.push(`Stored file ${k} was removed during the backup; it isn't included.`);
        continue;
      }
      await writer.addStream(`files/${k}`, size, await storage.get(k));
    }
    // The generated secret decrypts share-link tokens and webhook URLs: without it a restore
    // can't use them. VAPID keys keep existing push subscriptions working.
    if (config.secretGenerated)
      await writer.addBuffer('secret.key', await readFile(path.join(config.dataDir, 'secret.key')));
    const vapid = path.join(config.dataDir, 'vapid.json');
    if (existsSync(vapid)) await writer.addBuffer('vapid.json', await readFile(vapid));
    await writer.close();
    return { manifest: manifest!, warnings };
  } catch (err) {
    await writer.abort();
    await rm(out, { force: true });
    throw err;
  }
}

export interface RestoreResult {
  manifest: BackupManifest;
  tables: Record<string, number>;
  files: number;
  migratedAfter: string[];
  requeued: number;
  warnings: string[];
}

export class RestoreRefused extends Error {}

const EXT_MIME: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  json: 'application/json',
  dzi: 'application/xml',
  pdf: 'application/pdf',
};
const mimeFor = (key: string) =>
  EXT_MIME[/\.([a-z0-9]+)$/i.exec(key)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/** Whether the instance holds people or projects (restore only replaces an empty one). */
export async function instanceInUse(env: OpsEnv): Promise<string | null> {
  const db = env.handle.db as Kysely<any>;
  for (const t of ['users', 'projects']) {
    if (!(await tableExists(env.handle, t))) continue;
    const r = await db.selectFrom(t).select('id').limit(1).executeTakeFirst();
    if (r) return `the database already has ${t}`;
  }
  for await (const k of env.storage.list('')) {
    void k;
    return 'file storage is not empty';
  }
  return null;
}

export async function restore(
  env: OpsEnv,
  file: string,
  opts: { force?: boolean } = {},
): Promise<RestoreResult> {
  const { config, handle, storage } = env;
  const warnings: string[] = [];
  const { manifest: m } = await verifyArchive(file, BACKUP_FORMAT);
  const manifest = m as BackupManifest;
  if (manifest.formatVersion > BACKUP_FORMAT_VERSION)
    throw new RestoreRefused(
      `This backup uses format version ${manifest.formatVersion}; this build reads version ${BACKUP_FORMAT_VERSION}. Restore it with ${product.name} ${manifest.appVersion} or newer.`,
    );
  const unknown = manifest.migrations.filter((n) => !(n in MIGRATIONS));
  if (unknown.length)
    throw new RestoreRefused(
      `This backup comes from a newer ${product.name} (${manifest.appVersion}, migration ${unknown[0]}). Upgrade this installation to that version or newer, then restore.`,
    );

  const inUse = await instanceInUse(env);
  if (inUse && !opts.force)
    throw new RestoreRefused(
      `Restore needs an empty instance, but ${inUse}. Use a fresh data volume and database, or run with --force to erase everything here first.`,
    );

  // Start from nothing, then rebuild the schema exactly as it was when the backup was made.
  if (opts.force) {
    const keys: string[] = [];
    for await (const k of storage.list('')) keys.push(k);
    for (const k of keys) await storage.delete(k);
  }
  await dropAllTables(handle);
  const last = manifest.migrations.at(-1);
  if (last) await migrateTo(handle, last);
  const info = await schemaInfo(handle);

  const tables: Record<string, number> = {};
  let files = 0;
  const extra: { secret?: Buffer; vapid?: Buffer } = {};
  await handle.db.transaction().execute(async (tx) => {
    const db = tx as unknown as Kysely<any>;
    const inserted = new Set<string>();
    const writers: TableWriter[] = [];
    for await (const e of readArchive(file)) {
      const dbEntry = /^db\/([^/]+)\.jsonl$/.exec(e.name);
      if (dbEntry) {
        const name = dbEntry[1]!;
        const t = info.get(name);
        if (!t) throw new Error(`The backup has table ${name}, which its schema level doesn't.`);
        const w = new TableWriter(db, t, inserted);
        for await (const row of readLines(e.stream)) await w.add(row);
        await w.flush();
        inserted.add(name);
        writers.push(w);
        tables[name] = w.count;
        if (w.count !== manifest.tables[name])
          throw new Error(
            `Table ${name}: expected ${manifest.tables[name]} rows, read ${w.count}.`,
          );
        continue;
      }
      if (e.name.startsWith('files/')) {
        // References that pointed forward are set once every row is in.
        for (const w of writers.splice(0)) await w.finish();
        const key = e.name.slice('files/'.length);
        await storage.put(key, e.stream, e.size, mimeFor(key));
        files++;
        continue;
      }
      if (e.name === 'secret.key') extra.secret = await readAll(e.stream);
      else if (e.name === 'vapid.json') extra.vapid = await readAll(e.stream);
    }
    for (const w of writers) await w.finish();
    for (const name of Object.keys(manifest.tables))
      if (!(name in tables)) throw new Error(`The backup is missing table ${name}.`);
  });

  // A backup from an older version restores into a newer build.
  const migratedAfter = await migrate(handle);

  // Without renditions, every version is prepared again when the server starts.
  let requeued = 0;
  if (!manifest.renditions) {
    const db = handle.db;
    const versions = await db.selectFrom('proof_versions').select('id').execute();
    await db.transaction().execute(async (trx) => {
      await trx.deleteFrom('renditions').execute();
      await trx.deleteFrom('render_jobs').execute();
      await trx
        .updateTable('proof_versions')
        .set({
          render_status: 'queued',
          render_rev: null,
          render_error_code: null,
          render_error_detail: null,
        })
        .execute();
      for (const v of versions) await enqueueRender(trx, v.id);
    });
    requeued = versions.length;
  }

  if (extra.secret) {
    const s = extra.secret.toString('utf8').trim();
    if (config.secretGenerated) {
      await writeFile(path.join(config.dataDir, 'secret.key'), s + '\n', { mode: 0o600 });
    } else if (s !== config.secret) {
      warnings.push(
        `The backup holds the instance's generated secret, but ${envKey('SECRET')} is set to a different value here. Share links and Chat webhook URLs from the backup only work with the backup's secret: set ${envKey('SECRET')} to the contents of secret.key from the backup, or remove the variable so the restored secret.key is used.`,
      );
      await writeFile(path.join(config.dataDir, 'secret.key'), s + '\n', { mode: 0o600 });
    }
  } else if (manifest.secret === 'environment') {
    warnings.push(
      `The backup was made with ${envKey('SECRET')} set. Set the same value here, or existing share links and Chat webhook URLs won't work.`,
    );
  }
  if (extra.vapid && !process.env.VAPID_PUBLIC_KEY)
    await writeFile(path.join(config.dataDir, 'vapid.json'), extra.vapid, { mode: 0o600 });

  return { manifest, tables, files, migratedAfter, requeued, warnings };
}
