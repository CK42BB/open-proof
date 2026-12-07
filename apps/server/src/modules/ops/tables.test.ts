// SPDX-License-Identifier: AGPL-3.0-only
// TABLE_ORDER must cover every table in the migrated schema, parents before children. When this
// fails after you add a migration, add the new table to TABLE_ORDER in tables.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../db/index.js';
import { tempInstance } from '../../test/helpers.js';
import { isDerivedTable, schemaInfo, TABLE_ORDER, type TableInfo } from './tables.js';

let inst: Awaited<ReturnType<typeof tempInstance>>;
let info: Map<string, TableInfo>;
beforeAll(async () => {
  inst = await tempInstance();
  await migrate(inst.handle);
  info = await schemaInfo(inst.handle);
});
afterAll(() => inst?.close());

describe('TABLE_ORDER', () => {
  it('lists every table in the migrated schema', () => {
    const missing = [...info.keys()].filter((t) => !(TABLE_ORDER as readonly string[]).includes(t));
    expect(missing, 'add these tables to TABLE_ORDER in modules/ops/tables.ts').toEqual([]);
    expect(info.size).toBeGreaterThan(20);
  });

  it('puts parents first (a reference to a later table must be nullable, so it can be set last)', () => {
    const pos = (t: string) => (TABLE_ORDER as readonly string[]).indexOf(t);
    const wrong: string[] = [];
    for (const t of info.values())
      for (const fk of t.fks) {
        const col = t.columns.find((c) => c.name === fk.column);
        if (pos(fk.table) >= pos(t.name) && !col?.nullable)
          wrong.push(`${t.name}.${fk.column} → ${fk.table}`);
      }
    expect(wrong).toEqual([]);
  });

  it('skips bookkeeping and derived tables', () => {
    expect(isDerivedTable('kysely_migration')).toBe(true);
    expect(isDerivedTable('search_fts')).toBe(true);
    expect(isDerivedTable('search_fts_data')).toBe(true);
    expect(isDerivedTable('sqlite_sequence')).toBe(true);
    expect(isDerivedTable('search_docs')).toBe(false);
    expect(info.has('kysely_migration')).toBe(false);
    expect(info.get('folders')?.fks).toContainEqual({ column: 'parent_id', table: 'folders' });
    expect(info.get('participants')?.pk).toEqual(['proof_id', 'principal_type', 'principal_id']);
  });
});
