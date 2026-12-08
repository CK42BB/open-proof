// SPDX-License-Identifier: AGPL-3.0-only
// Backup/restore and export/import end to end, on the demo workspace (projects, versions,
// threads, a guest and a recorded decision). Runs on SQLite and, with DATABASE_URL, PostgreSQL.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, MIGRATIONS } from '../../db/index.js';
import { seedDemo } from '../../demo/seed.js';
import {
  PASSWORD,
  renders,
  startTestServer,
  tempInstance,
  type TestServer,
} from '../../test/helpers.js';
import { ArchiveWriter, readAll, readArchive } from './archive.js';
import { backup, restore, RestoreRefused, type OpsEnv } from './backup.js';
import { exportData, importData } from './export.js';
import { readTable, schemaInfo } from './tables.js';

type Inst = Awaited<ReturnType<typeof tempInstance>>;

let srv: TestServer;
let src: OpsEnv;
let work: string;
const instances: Inst[] = [];

async function fresh(opts: { sqlite?: boolean } = {}) {
  const i = await tempInstance(opts);
  instances.push(i);
  return i;
}

beforeAll(async () => {
  srv = await startTestServer({ RENDER_CONCURRENCY: '3' });
  await seedDemo(srv, { password: PASSWORD });
  await renders(srv);
  src = { config: srv.ctx.config, handle: srv.ctx.handle, storage: srv.ctx.storage };
  work = mkdtempSync(path.join(tmpdir(), 'ops-test-'));
}, 240_000);

afterAll(async () => {
  for (const i of instances) await i.close();
  await srv?.close();
  if (work) rmSync(work, { recursive: true, force: true });
});

/** Every row of every table, in primary-key order. */
async function dump(env: OpsEnv) {
  const out: Record<string, unknown[]> = {};
  for (const t of (await schemaInfo(env.handle)).values()) {
    const rows: unknown[] = [];
    for await (const r of readTable(env.handle.db as Kysely<any>, t)) rows.push(r);
    out[t.name] = rows;
  }
  return out;
}

/** sha256 of every stored object, by key. */
async function files(env: OpsEnv) {
  const out: Record<string, string> = {};
  for await (const k of env.storage.list('')) {
    const h = createHash('sha256');
    for await (const c of await env.storage.get(k)) h.update(c as Buffer);
    out[k] = h.digest('hex');
  }
  return out;
}

const decisions = (env: OpsEnv) =>
  env.handle.db.selectFrom('decisions').selectAll().orderBy('id').execute();

describe('backup and restore', () => {
  it('restores into a clean instance with identical rows in every table and identical files', async () => {
    const file = path.join(work, 'full.tar.gz');
    const r = await backup(src, file);
    expect(r.manifest).toMatchObject({
      format: 'oproof-backup',
      formatVersion: 1,
      dialect: src.handle.dialect,
      migrations: Object.keys(MIGRATIONS),
      renditions: true,
      secret: 'included',
    });
    expect(r.manifest.tables).not.toHaveProperty('kysely_migration');
    expect(r.manifest.tables.decisions).toBeGreaterThan(0);

    const target = await fresh();
    const res = await restore(target, file);
    expect(res.files).toBe(r.manifest.files.count);
    expect(await dump(target)).toEqual(await dump(src));
    expect(await files(target)).toEqual(await files(src));
    // The generated secret comes along, so share links keep working.
    expect(readFileSync(path.join(target.dir, 'secret.key'), 'utf8').trim()).toBe(
      src.config.secret,
    );
  }, 120_000);

  it('refuses a non-empty instance unless forced', async () => {
    const file = path.join(work, 'full.tar.gz');
    const target = await fresh();
    await restore(target, file);
    await expect(restore(target, file)).rejects.toThrow(RestoreRefused);
    await expect(restore(target, file)).rejects.toThrow(/empty instance/);
    await restore(target, file, { force: true });
    expect(await dump(target)).toEqual(await dump(src));
  }, 120_000);

  it('refuses a backup from a newer version and leaves the instance alone', async () => {
    const file = path.join(work, 'newer.tar.gz');
    const w = new ArchiveWriter(file);
    await w.addBuffer(
      'manifest.json',
      JSON.stringify({
        format: 'oproof-backup',
        formatVersion: 1,
        appVersion: '9.0.0',
        dialect: 'sqlite',
        migrations: [...Object.keys(MIGRATIONS), '9999_from_the_future'],
        renditions: true,
        tables: {},
        files: { count: 0, bytes: 0 },
      }),
    );
    await w.close();
    const target = await fresh();
    await migrate(target.handle);
    await target.handle.db
      .insertInto('org_settings')
      .values({ key: 'marker', value: 'kept' })
      .execute();
    await expect(restore(target, file)).rejects.toThrow(/newer/);
    const kept = await target.handle.db.selectFrom('org_settings').selectAll().execute();
    expect(kept).toContainEqual({ key: 'marker', value: 'kept' });
  });

  it('refuses a damaged archive before touching anything', async () => {
    const file = path.join(work, 'damaged.tar.gz');
    const bytes = readFileSync(path.join(work, 'full.tar.gz'));
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const target = await fresh();
    await expect(restore(target, file)).rejects.toThrow(/readable archive|incomplete/);
  });

  it('--no-renditions leaves previews out and queues every version to be prepared again', async () => {
    const file = path.join(work, 'lean.tar.gz');
    const r = await backup(src, file, { renditions: false });
    expect(r.manifest.renditions).toBe(false);
    expect(r.manifest.tables).not.toHaveProperty('renditions');
    const versions = await src.handle.db
      .selectFrom('proof_versions')
      .select('source_key')
      .execute();
    expect(r.manifest.files.count).toBe(versions.length);

    const target = await fresh();
    const res = await restore(target, file);
    expect(res.requeued).toBe(versions.length);
    const db = target.handle.db;
    expect(await db.selectFrom('renditions').selectAll().execute()).toEqual([]);
    const jobs = await db.selectFrom('render_jobs').selectAll().execute();
    expect(jobs).toHaveLength(versions.length);
    expect(jobs.every((j) => j.status === 'queued')).toBe(true);
    expect(Object.keys(await files(target)).sort()).toEqual(
      versions.map((v) => v.source_key).sort(),
    );
    expect(await decisions(target)).toEqual(await decisions(src));
  }, 120_000);
});

// With DATABASE_URL set, the source is PostgreSQL: move it to SQLite and back again.
describe.skipIf(!process.env.DATABASE_URL)('across databases', () => {
  it('PostgreSQL → SQLite → PostgreSQL keeps every row and file', async () => {
    const a = path.join(work, 'pg.tar.gz');
    await backup(src, a);
    const lite = await fresh({ sqlite: true });
    expect(lite.handle.dialect).toBe('sqlite');
    await restore(lite, a);
    expect(await dump(lite)).toEqual(await dump(src));
    const b = path.join(work, 'lite.tar.gz');
    expect((await backup(lite, b)).manifest.dialect).toBe('sqlite');
    const pg = await fresh();
    await restore(pg, b);
    expect(await dump(pg)).toEqual(await dump(src));
    expect(await files(pg)).toEqual(await files(src));
  }, 180_000);
});

describe('export and import', () => {
  const file = () => path.join(work, 'export.tar.gz');

  it('M4 exit: an export re-imports into a clean instance with identical decision records', async () => {
    const before = await decisions(src);
    expect(before.length).toBeGreaterThan(0);
    const r = await exportData(src, file());
    expect(r.manifest).toMatchObject({ format: 'oproof-export', formatVersion: 1 });
    expect(r.manifest.projects.length).toBe(3);

    const target = await fresh();
    await migrate(target.handle);
    const report = await importData(target, file());
    expect(report.skipped).toEqual([]);
    expect(report.imported).toHaveLength(3);

    // Every column of every decision record, byte for byte.
    expect(await decisions(target)).toEqual(before);

    // Originals came across with their recorded SHA-256.
    const versions = await target.handle.db.selectFrom('proof_versions').selectAll().execute();
    expect(versions.length).toBe(r.files);
    for (const v of versions) {
      const h = createHash('sha256');
      for await (const c of await target.storage.get(v.source_key)) h.update(c as Buffer);
      expect(h.digest('hex')).toBe(v.sha256);
      expect(v.render_status).toBe('queued');
    }
    expect(report.renderJobs).toBe(versions.length);
    expect(await target.handle.db.selectFrom('render_jobs').selectAll().execute()).toHaveLength(
      versions.length,
    );

    // The review history matches too; people exist as deactivated accounts without passwords.
    for (const t of ['threads', 'comments', 'participants', 'proof_stages', 'folders'] as const)
      expect(await target.handle.db.selectFrom(t).selectAll().execute(), t).toHaveLength(
        (await src.handle.db.selectFrom(t).selectAll().execute()).length,
      );
    const users = await target.handle.db.selectFrom('users').selectAll().execute();
    expect(users.length).toBe(report.createdUsers.length);
    expect(users.every((u) => u.password_hash === null && u.deactivated_at)).toBe(true);
    expect(report.createdGuests).toBeGreaterThan(0);

    // Importing again skips every project that is already there.
    const again = await importData(target, file());
    expect(again.imported).toEqual([]);
    expect(again.skipped.map((s) => s.reason)).toEqual(
      Array(3).fill('a project with this id already exists here'),
    );
    expect(await decisions(target)).toEqual(before);
  }, 120_000);

  it('maps people to existing accounts by email', async () => {
    const target = await fresh();
    await migrate(target.handle);
    const demo = await src.handle.db
      .selectFrom('users')
      .selectAll()
      .where('email', '=', 'ines@harrowpine.example')
      .executeTakeFirstOrThrow();
    await target.handle.db
      .insertInto('users')
      .values({ ...demo, id: '01JZZZZZZZZZZZZZZZZZZZZZZZ', password_hash: null })
      .execute();
    const report = await importData(target, file());
    expect(report.createdUsers.map((u) => u.email)).not.toContain(demo.email);
    const mine = await target.handle.db
      .selectFrom('decisions')
      .selectAll()
      .where('principal_email_snapshot', '=', demo.email)
      .execute();
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((d) => d.principal_id === '01JZZZZZZZZZZZZZZZZZZZZZZZ')).toBe(true);
  }, 120_000);

  it('exports one project on request', async () => {
    const one = (await src.handle.db.selectFrom('projects').select('id').execute())[0]!.id;
    const f = path.join(work, 'one.tar.gz');
    const r = await exportData(src, f, { projects: [one] });
    expect(r.manifest.projects.map((p) => p.id)).toEqual([one]);
    await expect(exportData(src, f, { projects: ['nope'] })).rejects.toThrow(/No project/);
  });

  it('leaves out secrets, sessions, share links, notifications and the audit log', async () => {
    const db = src.handle.db;
    // Make sure there is something secret to leak.
    await db.updateTable('users').set({ totp_secret: 'TOTPSECRETVALUE123' }).execute();
    const f = path.join(work, 'secrets.tar.gz');
    await exportData(src, f);
    const names: string[] = [];
    let text = '';
    for await (const e of readArchive(f)) {
      names.push(e.name);
      const b = await readAll(e.stream);
      if (!e.name.includes('/originals/')) text += b.toString('utf8');
    }
    for (const n of [
      'users',
      'sessions',
      'api_tokens',
      'audit_log',
      'share_links',
      'guest_sessions',
      'notifications',
      'push_subscriptions',
      'renditions',
    ])
      expect(names.some((x) => x.endsWith(`/${n}.jsonl`))).toBe(false);
    const secrets = [
      ...(await db.selectFrom('users').select('password_hash as v').execute()),
      ...(await db.selectFrom('sessions').select('token_hash as v').execute()),
      ...(await db.selectFrom('share_links').select('token_hash as v').execute()),
      ...(await db.selectFrom('share_links').select('token_enc as v').execute()),
      ...(await db.selectFrom('guest_sessions').select('token_hash as v').execute()),
    ]
      .map((r) => r.v)
      .filter((v): v is string => !!v);
    expect(secrets.length).toBeGreaterThan(0);
    for (const s of secrets)
      expect(text.includes(s), 'a secret value is in the export').toBe(false);
    expect(text).not.toContain('TOTPSECRETVALUE123');
    expect(text).not.toMatch(/password_hash|token_hash|totp_secret|recovery_codes|_enc"/);
    expect(existsSync(f)).toBe(true);
  });
});
