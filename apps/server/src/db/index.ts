// SPDX-License-Identifier: AGPL-3.0-only
// Database connection + migrations. SQLite is the zero-config default; PostgreSQL is
// selected when DATABASE_URL starts with postgres://.
// Ported from Chat apps/server/src/db/index.ts @ 6faa2f5.
import { Kysely, PostgresDialect, SqliteDialect } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import type { Config } from '../config.js';
import type { Database } from './schema.js';
import * as m0001 from './migrations/0001_core.js';
import * as m0002 from './migrations/0002_proof_core.js';
import * as m0003 from './migrations/0003_review_loop.js';
import * as m0004 from './migrations/0004_media.js';
import * as m0005 from './migrations/0005_workflow_compliance.js';
import * as m0006 from './migrations/0006_integrations_import.js';
import * as m0007 from './migrations/0007_release.js';

export type Dialect = 'sqlite' | 'postgres';
export type DB = Kysely<Database>;

export interface DbHandle {
  db: DB;
  dialect: Dialect;
  close(): Promise<void>;
}

export async function openDatabase(config: Config): Promise<DbHandle> {
  if (config.database.kind === 'postgres') {
    const pg = (await import('pg')).default;
    // Return BIGINT/COUNT as JS numbers (safe for our value ranges).
    pg.types.setTypeParser(20, (v: string) => Number(v));
    const pool = new pg.Pool({
      connectionString: config.database.url,
      max: config.database.poolMax,
    });
    const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
    return { db, dialect: 'postgres', close: () => db.destroy() };
  }
  const Sqlite = (await import('better-sqlite3')).default;
  const sqlite = new Sqlite(config.database.file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) });
  return { db, dialect: 'sqlite', close: () => db.destroy() };
}

/** Ordered, forward-only migration list. Each runs in its own transaction. */
export const MIGRATIONS: Record<string, { up: (db: Kysely<any>, d: Dialect) => Promise<void> }> = {
  '0001_core': m0001,
  '0002_proof_core': m0002,
  '0003_review_loop': m0003,
  '0004_media': m0004,
  '0005_workflow_compliance': m0005,
  '0006_integrations_import': m0006,
  '0007_release': m0007,
};

function migrator(handle: DbHandle) {
  const provider: MigrationProvider = {
    async getMigrations() {
      const out: Record<string, Migration> = {};
      for (const [name, mod] of Object.entries(MIGRATIONS)) {
        out[name] = { up: (db) => mod.up(db, handle.dialect) };
      }
      return out;
    },
  };
  return new Migrator({ db: handle.db, provider });
}

export async function migrate(handle: DbHandle): Promise<string[]> {
  const { error, results } = await migrator(handle).migrateToLatest();
  if (error) throw error;
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

/** Migrate up to and including `name` (restore brings an empty database to a backup's level). */
export async function migrateTo(handle: DbHandle, name: string): Promise<string[]> {
  const { error, results } = await migrator(handle).migrateTo(name);
  if (error) throw error;
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

/** Names of the migrations applied to this database, in order. */
export async function appliedMigrations(handle: DbHandle): Promise<string[]> {
  const all = await migrator(handle).getMigrations();
  return all.filter((m) => m.executedAt).map((m) => m.name);
}

export const bool = (v: unknown) => v === 1 || v === true || v === '1';
export const int = (v: boolean) => (v ? 1 : 0);
export function json<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}
