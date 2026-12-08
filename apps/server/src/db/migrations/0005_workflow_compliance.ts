// SPDX-License-Identifier: AGPL-3.0-only
// Workflow and compliance (M4): workflow templates, per-stage reminders, labels, the activity
// timeline, the search index, approval certificates and retention fields. Forward-only.
//
// Search (PRD §8.10): `search_docs` holds one row per searchable thing (a proof's name and
// description, a comment, a PDF page's text). SQLite indexes it with an FTS5 external-content
// table kept in step by triggers; PostgreSQL with a GIN expression index. Backups skip the FTS
// tables: restoring `search_docs` refills them through the triggers.
import { sql, type Kysely } from 'kysely';
import type { Dialect } from '../index.js';

export async function up(db: Kysely<any>, dialect: Dialect): Promise<void> {
  const s = db.schema;

  await s.alterTable('projects').addColumn('default_template_id', 'text').execute();
  await s
    .alterTable('projects')
    .addColumn('legal_hold', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();
  await s.alterTable('projects').addColumn('last_activity_at', 'text').execute();
  await sql`UPDATE projects SET last_activity_at = COALESCE(
      (SELECT MAX(updated_at) FROM proofs WHERE proofs.project_id = projects.id), created_at)`.execute(
    db,
  );

  // Null: the org's default reminders. Sent: the reminder keys already sent for this activation.
  await s.alterTable('proof_stages').addColumn('reminders_json', 'text').execute();
  await s
    .alterTable('proof_stages')
    .addColumn('reminders_sent_json', 'text', (c) => c.notNull().defaultTo('[]'))
    .execute();
  // Decisions brought in by an importer are historical (PRD §9); none exist yet.
  await s
    .alterTable('decisions')
    .addColumn('imported', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();
  // PDF text goes into the search index once per version (a background job).
  await s
    .alterTable('proof_versions')
    .addColumn('text_indexed', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();

  await s
    .createTable('workflow_templates')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('description', 'text', (c) => c.notNull().defaultTo(''))
    // Null: an org template.
    .addColumn('project_id', 'text', (c) => c.references('projects.id').onDelete('cascade'))
    .addColumn('on_new_version', 'text', (c) => c.notNull().defaultTo('restart_stage'))
    .addColumn('start_on_upload', 'integer', (c) => c.notNull().defaultTo(0))
    // Ordered stages with their reviewers (TemplateStage[]).
    .addColumn('stages_json', 'text', (c) => c.notNull())
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('workflow_templates_project_idx')
    .on('workflow_templates')
    .column('project_id')
    .execute();

  await s
    .createTable('labels')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('color', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('labels_name_uq').on('labels').column('name').unique().execute();
  await s
    .createTable('proof_labels')
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('label_id', 'text', (c) => c.notNull().references('labels.id').onDelete('cascade'))
    .addPrimaryKeyConstraint('proof_labels_pk', ['proof_id', 'label_id'])
    .execute();
  await s.createIndex('proof_labels_label_idx').on('proof_labels').column('label_id').execute();

  // Append-only, like decisions: rows are inserted and deleted only with their proof.
  await s
    .createTable('activity')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('project_id', 'text', (c) => c.notNull())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('actor_type', 'text')
    .addColumn('actor_id', 'text')
    .addColumn('type', 'text', (c) => c.notNull())
    .addColumn('data_json', 'text', (c) => c.notNull().defaultTo('{}'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('activity_proof_idx').on('activity').columns(['proof_id', 'id']).execute();

  await s
    .createTable('certificates')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('version_id', 'text')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    // SHA-256 of the canonical record at creation, to show whether it still matches.
    .addColumn('digest', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('certificates_proof_idx').on('certificates').column('proof_id').execute();

  await s
    .createTable('search_docs')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('project_id', 'text', (c) => c.notNull())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('thread_id', 'text')
    .addColumn('version_id', 'text')
    .addColumn('page', 'integer')
    .addColumn('visibility', 'text', (c) => c.notNull().defaultTo('everyone'))
    .addColumn('title', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('body', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('search_docs_proof_idx').on('search_docs').column('proof_id').execute();
  await s.createIndex('search_docs_project_idx').on('search_docs').column('project_id').execute();

  if (dialect === 'sqlite') {
    await sql`CREATE VIRTUAL TABLE search_fts USING fts5(
      title, body, content='search_docs', content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2')`.execute(db);
    await sql`CREATE TRIGGER search_docs_ai AFTER INSERT ON search_docs BEGIN
      INSERT INTO search_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
    END`.execute(db);
    await sql`CREATE TRIGGER search_docs_ad AFTER DELETE ON search_docs BEGIN
      INSERT INTO search_fts(search_fts, rowid, title, body)
        VALUES ('delete', old.rowid, old.title, old.body);
    END`.execute(db);
    await sql`CREATE TRIGGER search_docs_au AFTER UPDATE ON search_docs BEGIN
      INSERT INTO search_fts(search_fts, rowid, title, body)
        VALUES ('delete', old.rowid, old.title, old.body);
      INSERT INTO search_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
    END`.execute(db);
  } else {
    await sql`CREATE INDEX search_docs_fts_idx ON search_docs
      USING gin (to_tsvector('simple', title || ' ' || body))`.execute(db);
  }

  // Index what already exists: proofs and live comments (PDF text follows from a job).
  await sql`INSERT INTO search_docs (id, kind, project_id, proof_id, thread_id, version_id, page,
      visibility, title, body, updated_at)
    SELECT 'p:' || id, 'proof', project_id, id, NULL, NULL, NULL, 'everyone', name, description,
      updated_at FROM proofs`.execute(db);
  await sql`INSERT INTO search_docs (id, kind, project_id, proof_id, thread_id, version_id, page,
      visibility, title, body, updated_at)
    SELECT 'c:' || c.id, 'comment', p.project_id, t.proof_id, t.id, t.version_id, NULL,
      t.visibility, '', c.body, c.created_at
    FROM comments c JOIN threads t ON t.id = c.thread_id JOIN proofs p ON p.id = t.proof_id
    WHERE c.deleted_at IS NULL`.execute(db);
}
