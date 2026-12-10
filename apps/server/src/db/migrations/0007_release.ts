// SPDX-License-Identifier: AGPL-3.0-only
// Release 1.0 (M6): the client a project is for (PRD O-1). Forward-only.
import type { Kysely } from 'kysely';
import type { Dialect } from '../index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- migrations run on any schema
export async function up(db: Kysely<any>, _dialect: Dialect): Promise<void> {
  await db.schema
    .alterTable('projects')
    .addColumn('client', 'text', (c) => c.notNull().defaultTo(''))
    .execute();
}
