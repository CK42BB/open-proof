// SPDX-License-Identifier: AGPL-3.0-only
// `oproof export` and `oproof import`: data portability (not a backup). A documented, versioned,
// neutral archive of projects with their originals, review history and decision records, and
// nothing that grants access (no password hashes, tokens, sessions, share links, TOTP secrets).
// Format: docs/export-format.md. People are referenced by email and name; ids are kept, so an
// import into a clean instance reproduces decision records exactly.
/* eslint-disable @typescript-eslint/no-explicit-any -- tables and rows are read by name at run time */
import type { Kysely } from 'kysely';
import { product } from '@opensuite/brand';
import { VERSION } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { appliedMigrations, type DB } from '../../db/index.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import { audit } from '../admin/audit.js';
import { enqueueRender } from '../render/queue.js';
import {
  ArchiveWriter,
  hasher,
  readArchive,
  readLines,
  readAll,
  verifyArchive,
} from './archive.js';
import type { OpsEnv } from './backup.js';
import {
  jsonRow,
  orderedTables,
  readTable,
  schemaInfo,
  TableWriter,
  type TableInfo,
} from './tables.js';

export const EXPORT_FORMAT = 'oproof-export';
export const EXPORT_FORMAT_VERSION = 1;
export const ALREADY_HERE = 'a project with this id already exists here';

type Row = Record<string, unknown>;

/**
 * Never exported: identity and credentials, sessions, share links and guest access, operational
 * state (render jobs, uploads, renditions: a cache), notifications and push subscriptions, the
 * audit log, and the search index (rebuilt from the data). Projects, members, people and labels
 * are written separately.
 */
const NOT_EXPORTED = new Set([
  'users',
  'sessions',
  'identities',
  'invites',
  'api_tokens',
  'audit_log',
  'org_settings',
  'kv',
  'projects',
  'project_members',
  'renditions',
  'render_jobs',
  'uploads',
  'guests',
  'share_links',
  'guest_sessions',
  'sign_in_links',
  'email_codes',
  'share_link_events',
  'notifications',
  'push_subscriptions',
  'proof_follows',
  'search_docs',
  'labels',
]);

/** Columns that hold credentials or instance-bound ciphertext are dropped from every row. */
const SECRET_COLUMN = /(_hash|_enc|secret|token|recovery_codes)$/;

/** How each exported table is scoped to a project: the first column of these it has. */
const SCOPES = [
  ['project_id', 'projects'],
  ['proof_id', 'proofs'],
  ['version_id', 'proof_versions'],
  ['thread_id', 'threads'],
  ['comment_id', 'comments'],
] as const;

const scopeOf = (t: TableInfo) => SCOPES.find(([c]) => t.columns.some((x) => x.name === c));

const strip = (r: Row): Row =>
  Object.fromEntries(Object.entries(jsonRow(r)).filter(([k]) => !SECRET_COLUMN.test(k)));

async function* scoped(db: Kysely<any>, t: TableInfo, column: string, ids: string[]) {
  const sorted = [...ids].sort();
  // Bound the IN list, so large projects stay under parameter limits.
  for (let i = 0; i < sorted.length; i += 2000)
    yield* readTable(db, t, { column, values: sorted.slice(i, i + 2000) });
}

export interface ExportManifest {
  format: typeof EXPORT_FORMAT;
  formatVersion: number;
  product: string;
  appVersion: string;
  schema: string[];
  createdAt: string;
  projects: Array<{ id: string; name: string; proofs: number; versions: number }>;
}

export async function exportData(
  env: OpsEnv,
  out: string,
  opts: { projects?: string[] } = {},
): Promise<{ manifest: ExportManifest; people: number; files: number; bytes: number }> {
  const db = env.handle.db as Kysely<any>;
  const info = await schemaInfo(env.handle);
  const tables = orderedTables(info).filter((t) => !NOT_EXPORTED.has(t.name) && scopeOf(t));
  let projects = (await db.selectFrom('projects').selectAll().orderBy('id').execute()) as Row[];
  if (opts.projects?.length) {
    const missing = opts.projects.filter((id) => !projects.some((p) => p.id === id));
    if (missing.length) throw new Error(`No project with id ${missing.join(', ')}.`);
    projects = projects.filter((p) => opts.projects!.includes(String(p.id)));
  }
  const userIds = new Set(
    ((await db.selectFrom('users').select('id').execute()) as { id: string }[]).map((r) => r.id),
  );
  const guestIds = new Set(
    ((await db.selectFrom('guests').select('id').execute()) as { id: string }[]).map((r) => r.id),
  );
  const people = new Set<string>();
  const labelIds = new Set<string>();
  const note = (r: Row) => {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v !== 'string') continue;
      if (userIds.has(v) || guestIds.has(v)) people.add(v);
      if (k === 'label_id') labelIds.add(v);
    }
  };

  const summary: ExportManifest['projects'] = [];
  for (const p of projects) {
    const n = async (t: string) =>
      Number(
        (
          (await db
            .selectFrom(t)
            .select((eb) => eb.fn.countAll().as('n'))
            .where(
              t === 'proofs' ? 'project_id' : 'proof_id',
              t === 'proofs' ? '=' : 'in',
              t === 'proofs'
                ? p.id
                : db.selectFrom('proofs').select('id').where('project_id', '=', p.id),
            )
            .executeTakeFirst()) as { n: number }
        ).n,
      );
    summary.push({
      id: String(p.id),
      name: String(p.name),
      proofs: await n('proofs'),
      versions: await n('proof_versions'),
    });
  }
  const manifest: ExportManifest = {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    product: product.name,
    appVersion: VERSION,
    schema: await appliedMigrations(env.handle),
    createdAt: new Date().toISOString(),
    projects: summary,
  };

  const writer = new ArchiveWriter(out);
  let files = 0;
  let bytes = 0;
  try {
    await writer.addBuffer('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
    for (const p of projects) {
      const pid = String(p.id);
      const dir = `projects/${pid}`;
      note(p);
      const members = (await db
        .selectFrom('project_members as m')
        .innerJoin('users as u', 'u.id', 'm.user_id')
        .select(['m.user_id', 'u.email', 'u.display_name', 'm.role', 'm.created_at'])
        .where('m.project_id', '=', pid)
        .orderBy('m.user_id')
        .execute()) as Row[];
      for (const m of members) people.add(String(m.user_id));
      await writer.addBuffer(
        `${dir}/project.json`,
        JSON.stringify(
          {
            project: strip(p),
            members: members.map((m) => ({
              userId: m.user_id,
              email: m.email,
              name: m.display_name,
              role: m.role,
              createdAt: m.created_at,
            })),
          },
          null,
          2,
        ) + '\n',
      );
      const ids: Record<string, string[]> = { projects: [pid] };
      const versions: Row[] = [];
      for (const t of tables) {
        const [column, parent] = scopeOf(t)!;
        const parentIds = ids[parent] ?? [];
        const keep = ['proofs', 'proof_versions', 'threads', 'comments'].includes(t.name);
        if (keep) ids[t.name] = [];
        await writer.addLines(
          `${dir}/${t.name}.jsonl`,
          (async function* () {
            for await (const r of scoped(db, t, column, parentIds)) {
              note(r);
              if (keep) ids[t.name]!.push(String(r.id));
              if (t.name === 'proof_versions') versions.push(r);
              yield strip(r);
            }
          })(),
        );
      }
      for (const v of versions) {
        const key = String(v.source_key);
        const st = await env.storage.stat(key);
        if (!st)
          throw new Error(`The original of version ${v.id} is missing from storage (${key}).`);
        const sha = await writer.addStream(
          `${dir}/originals/${v.id}`,
          st.size,
          await env.storage.get(key),
        );
        if (sha !== v.sha256)
          throw new Error(`The original of version ${v.id} doesn't match its recorded SHA-256.`);
        files++;
        bytes += st.size;
      }
    }

    // People referenced anywhere in the exported rows: email and name, nothing that signs in.
    const users = (await db
      .selectFrom('users')
      .select(['id', 'email', 'display_name', 'deactivated_at'])
      .orderBy('id')
      .execute()) as Row[];
    const guests = (await db
      .selectFrom('guests')
      .select(['id', 'email', 'name', 'email_verified_at', 'erased_at', 'created_at'])
      .orderBy('id')
      .execute()) as Row[];
    await writer.addLines(
      'people.jsonl',
      (async function* () {
        for (const u of users)
          if (people.has(String(u.id)))
            yield {
              type: 'user',
              id: u.id,
              email: u.email,
              name: u.display_name,
              deactivated: !!u.deactivated_at,
            };
        for (const g of guests)
          if (people.has(String(g.id)))
            yield {
              type: 'guest',
              id: g.id,
              email: g.email,
              name: g.name,
              emailVerifiedAt: g.email_verified_at,
              erasedAt: g.erased_at,
              createdAt: g.created_at,
            };
      })(),
    );
    const labels = info.get('labels');
    if (labels)
      await writer.addLines(
        'labels.jsonl',
        (async function* () {
          for await (const r of scoped(db, labels, 'id', [...labelIds])) yield strip(r);
        })(),
      );
    await writer.close();
  } catch (err) {
    await writer.abort();
    const { rm } = await import('node:fs/promises');
    await rm(out, { force: true });
    throw err;
  }
  await audit({ db } as unknown as Ctx, {
    actorId: null,
    action: 'data.exported',
    targetType: 'org',
    metadata: { projects: summary.map((p) => p.id), via: 'cli' },
  });
  return { manifest, people: people.size, files, bytes };
}

export interface ImportReport {
  imported: Array<{ id: string; name: string; rows: Record<string, number>; originals: number }>;
  skipped: Array<{ id: string; name: string; reason: string }>;
  createdUsers: Array<{ email: string; name: string }>;
  createdGuests: number;
  renderJobs: number;
}

interface Person {
  type: 'user' | 'guest';
  id: string;
  email: string;
  name: string;
  emailVerifiedAt?: string | null;
  erasedAt?: string | null;
  createdAt?: string;
}

interface PendingProject {
  id: string;
  name: string;
  data: { project: Row; members: Array<Record<string, string>> };
  tables: Array<{ name: string; rows: Row[] }>;
  stored: string[];
  skip: string | null;
}

export async function importData(env: OpsEnv, file: string): Promise<ImportReport> {
  const { kept, manifest } = await verifyArchive(file, EXPORT_FORMAT, [
    'people.jsonl',
    'labels.jsonl',
  ]);
  if (manifest.formatVersion > EXPORT_FORMAT_VERSION)
    throw new Error(
      `This export uses format version ${manifest.formatVersion}; this build reads version ${EXPORT_FORMAT_VERSION}. Upgrade ${product.name} first.`,
    );
  const db = env.handle.db as Kysely<any>;
  const info = await schemaInfo(env.handle);
  const order = orderedTables(info).map((t) => t.name);
  const parse = (name: string) =>
    (kept.get(name)?.toString('utf8') ?? '')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Row);
  const people = new Map(parse('people.jsonl').map((p) => [String(p.id), p as unknown as Person]));
  const labels = new Map(parse('labels.jsonl').map((l) => [String(l.id), l]));

  const report: ImportReport = {
    imported: [],
    skipped: [],
    createdUsers: [],
    createdGuests: 0,
    renderJobs: 0,
  };
  /** Exported id → id in this instance, for people and labels matched to existing ones. */
  const idMap = new Map<string, string>();
  const resolved = new Set<string>();
  const remap = (r: Row): Row => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r))
      out[k] = typeof v === 'string' && idMap.has(v) ? idMap.get(v) : v;
    return out;
  };

  async function resolvePerson(tx: Kysely<any>, id: string) {
    if (resolved.has(id)) return;
    const p = people.get(id);
    if (!p) return;
    const email = p.email.toLowerCase();
    if (p.type === 'user') {
      const hit = (await tx
        .selectFrom('users')
        .select('id')
        .where('email', '=', email)
        .executeTakeFirst()) as { id: string } | undefined;
      if (hit) {
        if (hit.id !== id) idMap.set(id, hit.id);
      } else {
        const taken = await tx
          .selectFrom('users')
          .select('id')
          .where('id', '=', id)
          .executeTakeFirst();
        const newId = taken ? ulid() : id;
        if (newId !== id) idMap.set(id, newId);
        // Deactivated, without a password: references stay valid; an admin can reactivate.
        await tx
          .insertInto('users')
          .values({
            id: newId,
            email,
            display_name: p.name,
            role: 'member',
            avatar_file_id: null,
            timezone: 'UTC',
            password_hash: null,
            totp_secret: null,
            totp_enabled: 0,
            recovery_codes: null,
            preferences: '{}',
            bot_owner_id: null,
            bot_description: '',
            deactivated_at: nowIso(),
            last_seen_at: null,
            created_at: nowIso(),
          })
          .execute();
        report.createdUsers.push({ email, name: p.name });
      }
    } else {
      const hit = (await tx
        .selectFrom('guests')
        .select('id')
        .where('email', '=', email)
        .executeTakeFirst()) as { id: string } | undefined;
      if (hit) {
        if (hit.id !== id) idMap.set(id, hit.id);
      } else {
        const taken = await tx
          .selectFrom('guests')
          .select('id')
          .where('id', '=', id)
          .executeTakeFirst();
        const newId = taken ? ulid() : id;
        if (newId !== id) idMap.set(id, newId);
        await tx
          .insertInto('guests')
          .values({
            id: newId,
            email,
            name: p.name,
            email_verified_at: p.emailVerifiedAt ?? null,
            coached_at: null,
            erased_at: p.erasedAt ?? null,
            created_at: p.createdAt ?? nowIso(),
          })
          .execute();
        report.createdGuests++;
      }
    }
    resolved.add(id);
  }

  async function resolveLabel(tx: Kysely<any>, id: string, inserted: Set<string>) {
    if (resolved.has(id)) return;
    const l = labels.get(id);
    const t = info.get('labels');
    if (!l || !t) return;
    const same = await tx.selectFrom('labels').select('id').where('id', '=', id).executeTakeFirst();
    if (!same) {
      const byName =
        typeof l.name === 'string'
          ? ((await tx
              .selectFrom('labels')
              .select('id')
              .where('name', '=', l.name)
              .executeTakeFirst()) as { id: string } | undefined)
          : undefined;
      if (byName) idMap.set(id, byName.id);
      else {
        const w = new TableWriter(tx, t, inserted);
        await w.add(remap(l));
        await w.finish();
      }
    }
    resolved.add(id);
  }

  /**
   * A reference to something outside the export (an organization-wide workflow template, say)
   * that this instance doesn't have becomes NULL where the column allows it, instead of failing.
   */
  async function dropDangling(tx: Kysely<any>, p: PendingProject) {
    const sets = [{ name: 'projects', rows: [p.data.project] }, ...p.tables];
    const present = new Map<string, Set<string>>();
    for (const t of sets) present.set(t.name, new Set(t.rows.map((r) => String(r.id))));
    const exists = async (table: string, id: string) =>
      present.get(table)?.has(id) ||
      !!(await tx.selectFrom(table).select('id').where('id', '=', id).executeTakeFirst());
    for (const t of sets) {
      const ti = info.get(t.name);
      if (!ti) continue;
      for (const fk of ti.fks) {
        const target = info.get(fk.table);
        const col = ti.columns.find((c) => c.name === fk.column);
        if (['users', 'guests', 'labels'].includes(fk.table) || !col?.nullable) continue;
        if (!target?.pk.includes('id')) continue;
        for (const r of t.rows) {
          const v = r[fk.column];
          if (typeof v === 'string' && !(await exists(fk.table, v))) r[fk.column] = null;
        }
      }
    }
  }

  async function commit(p: PendingProject) {
    if (p.skip) {
      report.skipped.push({ id: p.id, name: p.name, reason: p.skip });
      return;
    }
    const rows: Record<string, number> = {};
    const versionIds: string[] = [];
    try {
      await db.transaction().execute(async (tx) => {
        const all = [p.data.project, ...p.tables.flatMap((t) => t.rows)];
        for (const r of all)
          for (const v of Object.values(r)) if (typeof v === 'string') await resolvePerson(tx, v);
        for (const m of p.data.members) await resolvePerson(tx, m.userId!);
        await dropDangling(tx, p);
        const inserted = new Set(['users', 'guests']);
        const projects = new TableWriter(tx, info.get('projects')!, inserted);
        await projects.add(remap(p.data.project));
        await projects.flush();
        inserted.add('projects');
        for (const m of p.data.members)
          await tx
            .insertInto('project_members')
            .values({
              project_id: p.id,
              user_id: idMap.get(m.userId!) ?? m.userId,
              role: m.role,
              created_at: m.createdAt,
            })
            .execute();
        rows.project_members = p.data.members.length;
        for (const r of all)
          if (typeof r.label_id === 'string') await resolveLabel(tx, r.label_id, inserted);
        inserted.add('labels');
        const writers: TableWriter[] = [];
        const tables = [...p.tables].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
        for (const t of tables) {
          const ti = info.get(t.name);
          if (!ti) continue; // A table this version doesn't have: nothing to put it in.
          const w = new TableWriter(tx, ti, inserted);
          for (const r of t.rows) {
            const row = remap(r);
            if (t.name === 'proof_versions') {
              // Previews are prepared again here; the originals are what was exported.
              Object.assign(row, {
                render_status: 'queued',
                render_rev: null,
                render_error_code: null,
                render_error_detail: null,
              });
              versionIds.push(String(row.id));
            }
            await w.add(row);
          }
          await w.flush();
          inserted.add(t.name);
          writers.push(w);
          rows[t.name] = w.count;
        }
        for (const w of writers) await w.finish();
        for (const v of versionIds) await enqueueRender(tx as unknown as DB, v);
      });
    } catch (err) {
      for (const k of p.stored) await env.storage.delete(k).catch(() => {});
      report.skipped.push({
        id: p.id,
        name: p.name,
        reason: `import failed: ${(err as Error).message}`,
      });
      return;
    }
    report.renderJobs += versionIds.length;
    report.imported.push({ id: p.id, name: p.name, rows, originals: p.stored.length });
  }

  let current: PendingProject | null = null;
  for await (const e of readArchive(file)) {
    const m = /^projects\/([^/]+)\/(.+)$/.exec(e.name);
    if (!m) continue;
    const [, pid, rest] = m as unknown as [string, string, string];
    if (rest === 'project.json') {
      if (current) await commit(current);
      const data = JSON.parse((await readAll(e.stream)).toString('utf8'));
      const exists = await db
        .selectFrom('projects')
        .select('id')
        .where('id', '=', pid)
        .executeTakeFirst();
      current = {
        id: pid,
        name: String(data.project?.name ?? pid),
        data,
        tables: [],
        stored: [],
        skip: exists ? ALREADY_HERE : null,
      };
      continue;
    }
    if (!current || current.id !== pid || current.skip) continue;
    const table = /^([a-z0-9_]+)\.jsonl$/.exec(rest);
    if (table) {
      const rows: Row[] = [];
      for await (const r of readLines(e.stream)) rows.push(r);
      current.tables.push({ name: table[1]!, rows });
      continue;
    }
    const orig = /^originals\/([^/]+)$/.exec(rest);
    if (orig) {
      const v = current.tables
        .find((t) => t.name === 'proof_versions')
        ?.rows.find((r) => r.id === orig[1]);
      if (!v) {
        current.skip = `original ${orig[1]} has no version`;
        continue;
      }
      const key = String(v.source_key);
      const h = hasher();
      await env.storage.delete(key).catch(() => {});
      await env.storage.put(key, e.stream.pipe(h.stream), e.size, String(v.mime));
      current.stored.push(key);
      if (h.digest() !== v.sha256 || h.bytes() !== Number(v.size)) {
        current.skip = `the original of version ${v.id} doesn't match its SHA-256`;
        for (const k of current.stored) await env.storage.delete(k).catch(() => {});
      }
    }
  }
  if (current) await commit(current);

  await audit({ db } as unknown as Ctx, {
    actorId: null,
    action: 'data.imported',
    targetType: 'org',
    metadata: {
      imported: report.imported.map((p) => p.id),
      skipped: report.skipped.map((p) => p.id),
      via: 'cli',
    },
  });
  return report;
}
