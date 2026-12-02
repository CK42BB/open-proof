// SPDX-License-Identifier: AGPL-3.0-only
// Proof core (M1): projects, folders, proofs, versions, renditions, the persisted render queue,
// resumable uploads, and threads with comments. Shapes follow PRD §8.4. Forward-only: never
// edit this file after a tagged release; add a new migration instead.
import type { Kysely } from 'kysely';
import type { Dialect } from '../index.js';

export async function up(db: Kysely<any>, _dialect: Dialect): Promise<void> {
  const s = db.schema;

  await s
    .createTable('projects')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('description', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('active'))
    .addColumn('due_at', 'text')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('archived_at', 'text')
    .execute();
  await s.createIndex('projects_status_idx').on('projects').column('status').execute();

  await s
    .createTable('project_members')
    .addColumn('project_id', 'text', (c) =>
      c.notNull().references('projects.id').onDelete('cascade'),
    )
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('role', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('project_members_pk', ['project_id', 'user_id'])
    .execute();
  await s.createIndex('project_members_user_idx').on('project_members').column('user_id').execute();

  await s
    .createTable('folders')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('project_id', 'text', (c) =>
      c.notNull().references('projects.id').onDelete('cascade'),
    )
    .addColumn('parent_id', 'text', (c) => c.references('folders.id').onDelete('cascade'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('position', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('folders_project_idx').on('folders').column('project_id').execute();
  await s.createIndex('folders_parent_idx').on('folders').column('parent_id').execute();

  await s
    .createTable('proofs')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('project_id', 'text', (c) =>
      c.notNull().references('projects.id').onDelete('cascade'),
    )
    .addColumn('folder_id', 'text', (c) => c.references('folders.id').onDelete('set null'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('description', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('draft'))
    .addColumn('owner_id', 'text', (c) => c.notNull())
    .addColumn('current_version_id', 'text')
    .addColumn('due_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('proofs_project_idx')
    .on('proofs')
    .columns(['project_id', 'folder_id'])
    .execute();

  await s
    .createTable('proof_versions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('source_key', 'text', (c) => c.notNull())
    .addColumn('sha256', 'text', (c) => c.notNull())
    .addColumn('size', 'bigint', (c) => c.notNull())
    .addColumn('mime', 'text', (c) => c.notNull())
    .addColumn('format', 'text', (c) => c.notNull())
    .addColumn('original_name', 'text', (c) => c.notNull())
    .addColumn('note', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('uploaded_by', 'text', (c) => c.notNull())
    .addColumn('render_status', 'text', (c) => c.notNull().defaultTo('queued'))
    .addColumn('render_error_code', 'text')
    .addColumn('render_error_detail', 'text')
    .addColumn('render_warnings', 'text', (c) => c.notNull().defaultTo('[]'))
    // Id of the render job whose output is current: part of rendition URLs, so they can be
    // cached as immutable and a re-render never serves stale files.
    .addColumn('render_rev', 'text')
    .addColumn('page_count', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('width', 'integer')
    .addColumn('height', 'integer')
    .addColumn('color_mode', 'text')
    .addColumn('icc_profile_name', 'text')
    .addColumn('dpi', 'integer')
    .addColumn('bit_depth', 'integer')
    .addColumn('page_sizes_json', 'text', (c) => c.notNull().defaultTo('[]'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('proof_versions_number_uq')
    .on('proof_versions')
    .columns(['proof_id', 'number'])
    .unique()
    .execute();
  await s
    .createIndex('proof_versions_sha_idx')
    .on('proof_versions')
    .columns(['proof_id', 'sha256'])
    .execute();

  await s
    .createTable('renditions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('version_id', 'text', (c) =>
      c.notNull().references('proof_versions.id').onDelete('cascade'),
    )
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('page', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('variant', 'text', (c) => c.notNull().defaultTo('default'))
    .addColumn('storage_key', 'text', (c) => c.notNull())
    .addColumn('width', 'integer')
    .addColumn('height', 'integer')
    .addColumn('bytes', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('mime', 'text', (c) => c.notNull())
    .addColumn('produced_by', 'text', (c) => c.notNull().defaultTo('server'))
    .addColumn('meta_json', 'text', (c) => c.notNull().defaultTo('{}'))
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('renditions_version_idx')
    .on('renditions')
    .columns(['version_id', 'kind', 'page'])
    .execute();

  // Persisted render queue (PRD §8.6): survives restarts; leases expire if a server dies mid-job.
  await s
    .createTable('render_jobs')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('version_id', 'text', (c) =>
      c.notNull().references('proof_versions.id').onDelete('cascade'),
    )
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('queued'))
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('run_after', 'text', (c) => c.notNull())
    .addColumn('locked_until', 'text')
    .addColumn('started_at', 'text')
    .addColumn('finished_at', 'text')
    .addColumn('error', 'text')
    .addColumn('worker_id', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('render_jobs_claim_idx')
    .on('render_jobs')
    .columns(['status', 'run_after'])
    .execute();
  await s.createIndex('render_jobs_version_idx').on('render_jobs').column('version_id').execute();

  // Resumable (tus) uploads in progress. Bytes live in <data>/uploads/<id> until finalized.
  await s
    .createTable('uploads')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('project_id', 'text', (c) => c.notNull())
    .addColumn('folder_id', 'text')
    .addColumn('proof_id', 'text')
    .addColumn('filename', 'text', (c) => c.notNull())
    .addColumn('note', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('length', 'bigint', (c) => c.notNull())
    .addColumn('offset', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('uploading'))
    .addColumn('result_json', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('uploads_user_idx').on('uploads').column('user_id').execute();
  await s.createIndex('uploads_updated_idx').on('uploads').column('updated_at').execute();

  // A thread is one placement of a conversation on a version. Carried placements share the
  // root's comments and status (root_id). Numbers are unique per version (PRD A-4).
  await s
    .createTable('threads')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('root_id', 'text', (c) => c.notNull())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('version_id', 'text', (c) =>
      c.notNull().references('proof_versions.id').onDelete('cascade'),
    )
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('page', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('frame_start', 'integer')
    .addColumn('frame_end', 'integer')
    .addColumn('time_start_ms', 'integer')
    .addColumn('time_end_ms', 'integer')
    .addColumn('shape_json', 'text')
    .addColumn('anchor_x', 'real')
    .addColumn('anchor_y', 'real')
    .addColumn('color', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('visibility', 'text', (c) => c.notNull().defaultTo('everyone'))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('open'))
    .addColumn('resolved_by', 'text')
    .addColumn('resolved_at', 'text')
    .addColumn('carried_from_id', 'text')
    .addColumn('ghost', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('position_changed', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('author_id', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('threads_number_uq')
    .on('threads')
    .columns(['version_id', 'number'])
    .unique()
    .execute();
  await s.createIndex('threads_root_idx').on('threads').column('root_id').execute();
  await s.createIndex('threads_proof_idx').on('threads').columns(['proof_id', 'status']).execute();

  await s
    .createTable('comments')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('thread_id', 'text', (c) => c.notNull())
    .addColumn('author_id', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('edited_at', 'text')
    .addColumn('deleted_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('comments_thread_idx').on('comments').columns(['thread_id', 'id']).execute();

  await s
    .createTable('comment_revisions')
    .addColumn('comment_id', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('edited_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('comment_revisions_idx')
    .on('comment_revisions')
    .column('comment_id')
    .execute();
}
