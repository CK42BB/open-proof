// SPDX-License-Identifier: AGPL-3.0-only
// Dialect-independent view of the live schema for backup, restore, export and import: which
// tables hold data, their columns, primary keys and foreign keys, read from the database itself
// so a table added by a later migration is picked up without changing this module.
/* eslint-disable @typescript-eslint/no-explicit-any -- tables and rows are read by name at run time */
import { sql, type Kysely } from 'kysely';
import type { DbHandle, Dialect } from '../../db/index.js';

/**
 * Restore and import insert tables in this order: parents before children. Hand-maintained on
 * purpose. `tables.test.ts` fails when a table exists in the migrated schema but is missing here,
 * or when a NOT NULL foreign key points at a table that comes later.
 *
 * WHEN YOU ADD A MIGRATION WITH A NEW TABLE, ADD IT HERE (after the tables it references).
 * Names that don't exist (yet) in a database are skipped, so listing a table early is harmless.
 */
export const TABLE_ORDER = [
  // 0001_core
  'users',
  'sessions',
  'identities',
  'invites',
  'api_tokens',
  'audit_log',
  'org_settings',
  'kv',
  // 0002_proof_core
  'projects',
  'project_members',
  'folders',
  'proofs',
  'proof_versions',
  'renditions',
  'render_jobs',
  'uploads',
  'threads',
  'comments',
  'comment_revisions',
  // 0003_review_loop
  'guests',
  'share_links',
  'guest_sessions',
  'sign_in_links',
  'email_codes',
  'share_link_events',
  'participants',
  'proof_stages',
  'decisions',
  'notifications',
  'push_subscriptions',
  'proof_follows',
  'comment_mentions',
  // 0005 (M4 workflow and compliance)
  'workflow_templates',
  'labels',
  'proof_labels',
  'activity',
  'search_docs',
  'certificates',
  // 0006 (M5 integrations and import)
  'webhooks',
  'webhook_deliveries',
  'chat_links',
  'imports',
  'import_map',
] as const;

/**
 * Derived tables that are never dumped: SQLite's own tables and full-text indexes (search_fts is
 * an FTS5 index over search_docs, kept in sync by triggers, so restoring search_docs refills it).
 * Virtual tables and their shadow tables are skipped generically as well.
 */
export const isDerivedTable = (name: string) =>
  /^sqlite_/.test(name) || /^search_fts/.test(name) || /^kysely_migration/.test(name);

export interface ColumnInfo {
  name: string;
  /** Lower-case declared type, e.g. 'text', 'integer', 'bigint', 'real'. */
  type: string;
  nullable: boolean;
}

export interface ForeignKey {
  column: string;
  table: string;
}

export interface TableInfo {
  name: string;
  columns: ColumnInfo[];
  /** Primary key columns in key order; empty when the table has none. */
  pk: string[];
  fks: ForeignKey[];
}

type Row = Record<string, unknown>;

async function rows<T>(db: Kysely<any>, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await q.execute(db)).rows as T[];
}

/** Every data table in the database (excluding derived and bookkeeping tables), by name. */
export async function schemaInfo(handle: DbHandle): Promise<Map<string, TableInfo>> {
  const db = handle.db as Kysely<any>;
  const out = new Map<string, TableInfo>();
  if (handle.dialect === 'sqlite') {
    const tables = await rows<{ name: string; sql: string | null }>(
      db,
      sql`select name, sql from sqlite_master where type = 'table' order by name`,
    );
    const virtual = tables
      .filter((t) => /^\s*create\s+virtual\s+table/i.test(t.sql ?? ''))
      .map((t) => t.name);
    for (const t of tables) {
      if (isDerivedTable(t.name) || virtual.includes(t.name)) continue;
      if (virtual.some((v) => t.name.startsWith(`${v}_`))) continue;
      const cols = await rows<{
        name: string;
        type: string;
        notnull: number;
        pk: number;
        hidden: number;
      }>(db, sql`select * from pragma_table_xinfo(${t.name})`);
      const fks = await rows<{ table: string; from: string }>(
        db,
        sql`select * from pragma_foreign_key_list(${t.name})`,
      );
      out.set(t.name, {
        name: t.name,
        // hidden 2/3 are generated columns: never inserted.
        columns: cols
          .filter((c) => !c.hidden)
          .map((c) => ({ name: c.name, type: c.type.toLowerCase(), nullable: !c.notnull })),
        pk: cols
          .filter((c) => c.pk > 0)
          .sort((a, b) => a.pk - b.pk)
          .map((c) => c.name),
        fks: fks.map((f) => ({ column: f.from, table: f.table })),
      });
    }
    return out;
  }
  const cols = await rows<{
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
    is_generated: string;
  }>(
    db,
    sql`select c.table_name, c.column_name, c.data_type, c.is_nullable, c.is_generated
        from information_schema.columns c
        join information_schema.tables t
          on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = current_schema() and t.table_type = 'BASE TABLE'
        order by c.table_name, c.ordinal_position`,
  );
  const pks = await rows<{ table_name: string; column_name: string }>(
    db,
    sql`select k.table_name, k.column_name
        from information_schema.table_constraints tc
        join information_schema.key_column_usage k
          on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema
        where tc.table_schema = current_schema() and tc.constraint_type = 'PRIMARY KEY'
        order by k.table_name, k.ordinal_position`,
  );
  const fks = await rows<{ table_name: string; column_name: string; ref_table: string }>(
    db,
    sql`select k.table_name, k.column_name, u.table_name as ref_table
        from information_schema.table_constraints tc
        join information_schema.key_column_usage k
          on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema
        join information_schema.constraint_column_usage u
          on u.constraint_name = tc.constraint_name and u.table_schema = tc.table_schema
        where tc.table_schema = current_schema() and tc.constraint_type = 'FOREIGN KEY'`,
  );
  for (const c of cols) {
    if (isDerivedTable(c.table_name)) continue;
    let t = out.get(c.table_name);
    if (!t) {
      t = { name: c.table_name, columns: [], pk: [], fks: [] };
      out.set(c.table_name, t);
    }
    if (c.is_generated === 'ALWAYS') continue;
    t.columns.push({
      name: c.column_name,
      type: c.data_type.toLowerCase(),
      nullable: c.is_nullable === 'YES',
    });
  }
  for (const p of pks) out.get(p.table_name)?.pk.push(p.column_name);
  for (const f of fks)
    out.get(f.table_name)?.fks.push({ column: f.column_name, table: f.ref_table });
  return out;
}

/** Tables in insert order: TABLE_ORDER first, then any table it doesn't know (by name). */
export function orderedTables(info: Map<string, TableInfo>): TableInfo[] {
  const known = TABLE_ORDER.filter((n) => info.has(n)).map((n) => info.get(n)!);
  const rest = [...info.values()]
    .filter((t) => !(TABLE_ORDER as readonly string[]).includes(t.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...known, ...rest];
}

/** Columns that order a table's rows: its primary key, or every column when it has none. */
export const orderColumns = (t: TableInfo) => (t.pk.length ? t.pk : t.columns.map((c) => c.name));

/**
 * Read a table in primary-key order, a page at a time (keyset pagination; offsets for tables
 * without a primary key), so a large table never sits in memory.
 */
export async function* readTable(
  db: Kysely<any>,
  t: TableInfo,
  where?: { column: string; values: string[] },
  pageSize = 1000,
): AsyncIterable<Row> {
  const order = orderColumns(t);
  if (where && !where.values.length) return;
  let last: Row | null = null;
  let offset = 0;
  for (;;) {
    let q = db.selectFrom(t.name).selectAll();
    if (where) q = q.where(where.column, 'in', where.values);
    if (t.pk.length && last) {
      const after = last;
      q =
        t.pk.length === 1
          ? q.where(t.pk[0]!, '>', after[t.pk[0]!])
          : q.where(
              sql<boolean>`(${sql.join(t.pk.map((c) => sql.ref(c)))}) > (${sql.join(t.pk.map((c) => after[c]))})`,
            );
    }
    for (const c of order) q = q.orderBy(c);
    q = q.limit(pageSize);
    if (!t.pk.length) q = q.offset(offset);
    const page = (await q.execute()) as Row[];
    for (const r of page) yield r;
    if (page.length < pageSize) return;
    last = page.at(-1)!;
    offset += page.length;
  }
}

const NUMERIC = /int|real|double|numeric|decimal|float/;

/** Make a value read from either dialect fit a column of this database. */
export function normalizeValue(v: unknown, col: ColumnInfo | undefined): unknown {
  if (v === undefined || v === null) return null;
  const type = col?.type ?? 'text';
  if (NUMERIC.test(type)) {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
    return v;
  }
  if (type === 'boolean') return v === true || v === 1 || v === '1' || v === 'true';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && !Buffer.isBuffer(v)) return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' && /char|text/.test(type)) return String(v);
  return v;
}

/** A JSON-safe copy of a row (Dates as ISO strings, Buffers as base64 objects). */
export function jsonRow(r: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) {
    out[k] =
      v instanceof Date
        ? v.toISOString()
        : Buffer.isBuffer(v)
          ? { $base64: v.toString('base64') }
          : typeof v === 'bigint'
            ? Number(v)
            : v;
  }
  return out;
}

/**
 * Inserts rows of one table in batches. Foreign keys that point at the same table or at a table
 * inserted later (folders.parent_id, cycles between tables) are inserted as NULL and set by
 * `finish()`, once every table is in, so row order never matters.
 */
export class TableWriter {
  private batch: Row[] = [];
  private deferred: Array<{ key: Row; set: Row }> = [];
  private readonly columns: Map<string, ColumnInfo>;
  private readonly deferCols: string[];
  private readonly batchSize: number;
  count = 0;

  constructor(
    private db: Kysely<any>,
    readonly table: TableInfo,
    insertedBefore: Set<string>,
  ) {
    this.columns = new Map(table.columns.map((c) => [c.name, c]));
    this.deferCols = table.fks
      .filter((f) => f.table === table.name || !insertedBefore.has(f.table))
      .map((f) => f.column)
      .filter((c) => this.columns.get(c)?.nullable && table.pk.length > 0);
    // Stay well under SQLite's and PostgreSQL's bound-parameter limits.
    this.batchSize = Math.max(1, Math.min(500, Math.floor(20_000 / table.columns.length)));
  }

  async add(row: Row) {
    const out: Row = {};
    for (const c of this.table.columns) {
      if (!(c.name in row)) continue;
      let v = row[c.name];
      if (v && typeof v === 'object' && '$base64' in (v as Row))
        v = Buffer.from(String((v as Row).$base64), 'base64');
      out[c.name] = normalizeValue(v, c);
    }
    const set: Row = {};
    for (const c of this.deferCols) {
      if (out[c] !== null && out[c] !== undefined) {
        set[c] = out[c];
        out[c] = null;
      }
    }
    if (Object.keys(set).length) {
      this.deferred.push({
        key: Object.fromEntries(this.table.pk.map((k) => [k, out[k]])),
        set,
      });
    }
    this.batch.push(out);
    this.count++;
    if (this.batch.length >= this.batchSize) await this.flush();
  }

  async flush() {
    if (!this.batch.length) return;
    const rows = this.batch;
    this.batch = [];
    await this.db.insertInto(this.table.name).values(rows).execute();
  }

  /** Set the deferred references. Call after every table has been written. */
  async finish() {
    await this.flush();
    for (const d of this.deferred) {
      let q = this.db.updateTable(this.table.name).set(d.set);
      for (const [k, v] of Object.entries(d.key)) q = q.where(k, '=', v);
      await q.execute();
    }
    this.deferred = [];
  }
}

/** Drop every table (and view) so migrations can rebuild the schema from nothing. */
export async function dropAllTables(handle: DbHandle) {
  const db = handle.db as Kysely<any>;
  if (handle.dialect === 'sqlite') {
    const objs = await rows<{ name: string; type: string; sql: string | null }>(
      db,
      sql`select name, type, sql from sqlite_master where type in ('table', 'view') and name not like 'sqlite_%'`,
    );
    await sql`PRAGMA foreign_keys = OFF`.execute(db);
    try {
      // Views first, then virtual tables (they drop their shadow tables), then the rest.
      const rank = (o: (typeof objs)[number]) =>
        o.type === 'view' ? 0 : /create\s+virtual/i.test(o.sql ?? '') ? 1 : 2;
      for (const o of objs.sort((a, b) => rank(a) - rank(b))) {
        await sql
          .raw(
            `DROP ${o.type === 'view' ? 'VIEW' : 'TABLE'} IF EXISTS "${o.name.replace(/"/g, '""')}"`,
          )
          .execute(db);
      }
    } finally {
      await sql`PRAGMA foreign_keys = ON`.execute(db);
    }
    return;
  }
  const views = await rows<{ name: string }>(
    db,
    sql`select table_name as name from information_schema.views where table_schema = current_schema()`,
  );
  for (const v of views) await sql`DROP VIEW IF EXISTS ${sql.id(v.name)} CASCADE`.execute(db);
  const tables = await rows<{ name: string }>(
    db,
    sql`select tablename as name from pg_tables where schemaname = current_schema()`,
  );
  for (const t of tables) await sql`DROP TABLE IF EXISTS ${sql.id(t.name)} CASCADE`.execute(db);
}

/** Whether a table exists (used before the schema is known, e.g. on a never-migrated database). */
export async function tableExists(handle: DbHandle, name: string): Promise<boolean> {
  const db = handle.db as Kysely<any>;
  const r =
    handle.dialect === 'sqlite'
      ? await rows(db, sql`select 1 from sqlite_master where type = 'table' and name = ${name}`)
      : await rows(
          db,
          sql`select 1 from pg_tables where schemaname = current_schema() and tablename = ${name}`,
        );
  return r.length > 0;
}

export const dialectName = (d: Dialect) => (d === 'sqlite' ? 'SQLite' : 'PostgreSQL');
