// SPDX-License-Identifier: AGPL-3.0-only
// Review loop (M2): guests and their sessions, sign-in links and email codes, share links with
// an access log, participants, review stages, the append-only decision record, notifications,
// Web Push subscriptions, follows and mentions. Shapes follow PRD §8.4. Forward-only.
import type { Kysely } from 'kysely';
import type { Dialect } from '../index.js';

export async function up(db: Kysely<any>, _dialect: Dialect): Promise<void> {
  const s = db.schema;

  // Comments and threads can now be written by guests too.
  await s
    .alterTable('threads')
    .addColumn('author_type', 'text', (c) => c.notNull().defaultTo('user'))
    .execute();
  await s
    .alterTable('comments')
    .addColumn('author_type', 'text', (c) => c.notNull().defaultTo('user'))
    .execute();
  await s.alterTable('projects').addColumn('chat_webhook_url_enc', 'text').execute();
  await s
    .alterTable('proofs')
    .addColumn('on_new_version', 'text', (c) => c.notNull().defaultTo('restart_stage'))
    .execute();
  await s.alterTable('proofs').addColumn('locked_at', 'text').execute();
  await s.alterTable('proofs').addColumn('locked_by', 'text').execute();

  await s
    .createTable('guests')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('email', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('email_verified_at', 'text')
    .addColumn('coached_at', 'text')
    .addColumn('erased_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('guests_email_uq').on('guests').column('email').unique().execute();

  await s
    .createTable('share_links')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('project_id', 'text', (c) =>
      c.notNull().references('projects.id').onDelete('cascade'),
    )
    .addColumn('target_type', 'text', (c) => c.notNull())
    .addColumn('target_id', 'text', (c) => c.notNull())
    .addColumn('token_hash', 'text', (c) => c.notNull())
    // The token encrypted with the instance secret, so managers can copy the link again.
    .addColumn('token_enc', 'text', (c) => c.notNull())
    .addColumn('label', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('can_comment', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('can_download', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('can_decide', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('password_hash', 'text')
    .addColumn('require_verified_email', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('expires_at', 'text')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('revoked_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('share_links_token_uq')
    .on('share_links')
    .column('token_hash')
    .unique()
    .execute();
  await s.createIndex('share_links_project_idx').on('share_links').column('project_id').execute();
  await s
    .createIndex('share_links_target_idx')
    .on('share_links')
    .columns(['target_type', 'target_id'])
    .execute();

  await s
    .createTable('guest_sessions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    // Null until a share-link visitor says who they are.
    .addColumn('guest_id', 'text', (c) => c.references('guests.id').onDelete('cascade'))
    .addColumn('share_link_id', 'text', (c) => c.references('share_links.id').onDelete('cascade'))
    .addColumn('token_hash', 'text', (c) => c.notNull())
    .addColumn('ip', 'text', (c) => c.notNull())
    .addColumn('user_agent', 'text', (c) => c.notNull())
    .addColumn('verified_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('last_seen_at', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .addColumn('hard_expires_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('guest_sessions_token_uq')
    .on('guest_sessions')
    .column('token_hash')
    .unique()
    .execute();
  await s.createIndex('guest_sessions_guest_idx').on('guest_sessions').column('guest_id').execute();
  await s
    .createIndex('guest_sessions_link_idx')
    .on('guest_sessions')
    .column('share_link_id')
    .execute();

  await s
    .createTable('sign_in_links')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('guest_id', 'text', (c) => c.notNull().references('guests.id').onDelete('cascade'))
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('code_hash', 'text', (c) => c.notNull())
    // 'email': we sent it, so redeeming it proves the email. 'manual': copied by staff.
    .addColumn('delivery', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .addColumn('used_at', 'text')
    .addColumn('created_by', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('sign_in_links_code_uq')
    .on('sign_in_links')
    .column('code_hash')
    .unique()
    .execute();
  await s.createIndex('sign_in_links_guest_idx').on('sign_in_links').column('guest_id').execute();
  await s.createIndex('sign_in_links_proof_idx').on('sign_in_links').column('proof_id').execute();

  await s
    .createTable('email_codes')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('session_id', 'text', (c) =>
      c.notNull().references('guest_sessions.id').onDelete('cascade'),
    )
    .addColumn('email', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('code_hash', 'text', (c) => c.notNull())
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('expires_at', 'text', (c) => c.notNull())
    .addColumn('used_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s.createIndex('email_codes_session_idx').on('email_codes').column('session_id').execute();

  await s
    .createTable('share_link_events')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('share_link_id', 'text', (c) =>
      c.notNull().references('share_links.id').onDelete('cascade'),
    )
    .addColumn('guest_id', 'text')
    .addColumn('action', 'text', (c) => c.notNull())
    .addColumn('proof_id', 'text')
    .addColumn('ip', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('share_link_events_link_idx')
    .on('share_link_events')
    .columns(['share_link_id', 'id'])
    .execute();

  await s
    .createTable('participants')
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('principal_type', 'text', (c) => c.notNull())
    .addColumn('principal_id', 'text', (c) => c.notNull())
    .addColumn('role', 'text', (c) => c.notNull())
    .addColumn('stage_position', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('visible_to_guests', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('allow_download', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('invited_by', 'text')
    .addColumn('invited_at', 'text', (c) => c.notNull())
    .addColumn('last_viewed_version_id', 'text')
    .addColumn('last_viewed_at', 'text')
    .addPrimaryKeyConstraint('participants_pk', ['proof_id', 'principal_type', 'principal_id'])
    .execute();
  await s
    .createIndex('participants_principal_idx')
    .on('participants')
    .columns(['principal_type', 'principal_id'])
    .execute();

  await s
    .createTable('proof_stages')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('position', 'integer', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('rule', 'text', (c) => c.notNull())
    .addColumn('quorum_n', 'integer')
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('outcome', 'text')
    .addColumn('started_at', 'text')
    .addColumn('due_at', 'text')
    .addColumn('completed_at', 'text')
    .addColumn('deadline_hours', 'integer')
    .addColumn('auto_start', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('lock_on_approve', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();
  await s
    .createIndex('proof_stages_uq')
    .on('proof_stages')
    .columns(['proof_id', 'position'])
    .unique()
    .execute();

  // Append-only evidence (PRD D-7): never updated except superseded_by, never deleted except
  // with its proof. Snapshots keep the record intact after a guest is erased.
  await s
    .createTable('decisions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('version_id', 'text', (c) => c.notNull())
    .addColumn('version_number', 'integer', (c) => c.notNull())
    .addColumn('version_sha256', 'text', (c) => c.notNull())
    .addColumn('stage_id', 'text', (c) => c.notNull())
    .addColumn('stage_name', 'text', (c) => c.notNull())
    .addColumn('principal_type', 'text', (c) => c.notNull())
    .addColumn('principal_id', 'text', (c) => c.notNull())
    .addColumn('principal_email_snapshot', 'text', (c) => c.notNull())
    .addColumn('principal_name_snapshot', 'text', (c) => c.notNull())
    .addColumn('decision', 'text', (c) => c.notNull())
    .addColumn('note', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('open_threads_count', 'integer', (c) => c.notNull())
    .addColumn('recorded_by_user_id', 'text')
    .addColumn('on_behalf_reason', 'text')
    .addColumn('ip', 'text')
    .addColumn('user_agent', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addColumn('superseded_by', 'text')
    .execute();
  await s.createIndex('decisions_proof_idx').on('decisions').columns(['proof_id', 'id']).execute();

  await s
    .createTable('notifications')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('recipient_type', 'text', (c) => c.notNull())
    .addColumn('recipient_id', 'text', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('proof_id', 'text')
    .addColumn('thread_id', 'text')
    .addColumn('actor_type', 'text')
    .addColumn('actor_id', 'text')
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    .addColumn('url', 'text', (c) => c.notNull())
    // Sent at once (review requests, mentions) or waiting for the digest.
    .addColumn('urgent', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('read_at', 'text')
    .addColumn('emailed_at', 'text')
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('notifications_recipient_idx')
    .on('notifications')
    .columns(['recipient_type', 'recipient_id', 'id'])
    .execute();
  await s
    .createIndex('notifications_email_idx')
    .on('notifications')
    .columns(['emailed_at', 'read_at'])
    .execute();

  await s
    .createTable('push_subscriptions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('endpoint', 'text', (c) => c.notNull())
    .addColumn('p256dh', 'text', (c) => c.notNull())
    .addColumn('auth', 'text', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .execute();
  await s
    .createIndex('push_subscriptions_endpoint_uq')
    .on('push_subscriptions')
    .column('endpoint')
    .unique()
    .execute();
  await s
    .createIndex('push_subscriptions_user_idx')
    .on('push_subscriptions')
    .column('user_id')
    .execute();

  await s
    .createTable('proof_follows')
    .addColumn('proof_id', 'text', (c) => c.notNull().references('proofs.id').onDelete('cascade'))
    .addColumn('user_id', 'text', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('following', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('proof_follows_pk', ['proof_id', 'user_id'])
    .execute();
  await s.createIndex('proof_follows_user_idx').on('proof_follows').column('user_id').execute();

  await s
    .createTable('comment_mentions')
    .addColumn('comment_id', 'text', (c) => c.notNull())
    .addColumn('principal_type', 'text', (c) => c.notNull())
    .addColumn('principal_id', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('comment_mentions_pk', [
      'comment_id',
      'principal_type',
      'principal_id',
    ])
    .execute();
  await s
    .createIndex('comment_mentions_principal_idx')
    .on('comment_mentions')
    .columns(['principal_type', 'principal_id'])
    .execute();
  await s.createIndex('decisions_version_idx').on('decisions').column('version_id').execute();
}
