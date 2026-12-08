// SPDX-License-Identifier: AGPL-3.0-only
// Integrations and import (M5): outgoing webhooks and their delivery queue, links between Chat
// users and accounts here (for the slash command), import runs and the map of what each run
// created (for undo), an "approximate position" flag on imported threads, and a description for
// bot accounts. Forward-only.
import type { Kysely } from 'kysely';
import type { Dialect } from '../index.js';

export async function up(db: Kysely<any>, _dialect: Dialect): Promise<void> {
  const s = db.schema;

  await s
    .alterTable('users')
    .addColumn('bot_description', 'text', (c) => c.notNull().defaultTo(''))
    .execute();

  // Imported comments whose vendor position couldn't be converted exactly (PRD §9 rule 4).
  await s
    .alterTable('threads')
    .addColumn('approximate', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();

  // ----- Outgoing webhooks (PRD I-4) -----
  await s
    .createTable('webhooks')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('url', 'text', (c) => c.notNull())
    // The signing secret, encrypted at rest (shown once when created or rotated).
    .addColumn('secret_enc', 'text', (c) => c.notNull())
    .addColumn('events_json', 'text', (c) => c.notNull())
    // Null: every project.
    .addColumn('project_id', 'text', (c) => c.references('projects.id').onDelete('cascade'))
    .addColumn('active', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('consecutive_failures', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('disabled_reason', 'text')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('webhooks_project_idx').on('webhooks').column('project_id').execute();

  await s
    .createTable('webhook_deliveries')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('webhook_id', 'text', (c) =>
      c.notNull().references('webhooks.id').onDelete('cascade'),
    )
    .addColumn('event', 'text', (c) => c.notNull())
    .addColumn('payload_json', 'text', (c) => c.notNull())
    // pending | delivered | failed
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('next_attempt_at', 'text', (c) => c.notNull())
    .addColumn('locked_until', 'text')
    .addColumn('last_status', 'integer')
    .addColumn('last_error', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('delivered_at', 'text')
    .execute();
  await s
    .createIndex('webhook_deliveries_due_idx')
    .on('webhook_deliveries')
    .columns(['status', 'next_attempt_at'])
    .execute();
  await s
    .createIndex('webhook_deliveries_hook_idx')
    .on('webhook_deliveries')
    .columns(['webhook_id', 'id'])
    .execute();

  // ----- Chat slash command (PRD I-6): which Chat user is which person here -----
  await s
    .createTable('chat_links')
    .addColumn('chat_user_id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('chat_user_name', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('chat_links_user_idx').on('chat_links').column('user_id').execute();

  // ----- Import (PRD §6.13, §9) -----
  await s
    .createTable('imports')
    .addColumn('id', 'text', (c) => c.primaryKey())
    // archive, or a service id (see modules/import/routes.ts)
    .addColumn('source', 'text', (c) => c.notNull())
    // preparing | ready | running | done | failed | undoing | undone
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('options_json', 'text', (c) => c.notNull().defaultTo('{}'))
    .addColumn('preview_json', 'text')
    .addColumn('report_json', 'text')
    // Projects finished so far, so a run resumes after a restart.
    .addColumn('checkpoint_json', 'text', (c) => c.notNull().defaultTo('[]'))
    // The customer's vendor credential, encrypted; removed when the run ends or after 7 days.
    .addColumn('credentials_enc', 'text')
    .addColumn('credentials_expire_at', 'text')
    // Archive imports: the uploaded zip in storage until the run ends.
    .addColumn('staging_key', 'text')
    .addColumn('error', 'text')
    .addColumn('progress_json', 'text', (c) => c.notNull().defaultTo('{}'))
    .addColumn('locked_until', 'text')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('started_at', 'text')
    .addColumn('finished_at', 'text')
    .addColumn('undone_at', 'text')
    .execute();
  await s.createIndex('imports_status_idx').on('imports').column('status').execute();

  // Everything a run created, in creation order, so undo removes it in reverse.
  await s
    .createTable('import_map')
    .addColumn('import_id', 'text', (c) => c.notNull().references('imports.id').onDelete('cascade'))
    .addColumn('seq', 'integer', (c) => c.notNull())
    .addColumn('entity_type', 'text', (c) => c.notNull())
    .addColumn('entity_id', 'text', (c) => c.notNull())
    .addColumn('source_id', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('import_map_pk', ['import_id', 'entity_type', 'entity_id'])
    .execute();
  await s
    .createIndex('import_map_seq_idx')
    .on('import_map')
    .columns(['import_id', 'seq'])
    .execute();
  await s
    .createIndex('import_map_entity_idx')
    .on('import_map')
    .columns(['entity_type', 'entity_id'])
    .execute();
}
