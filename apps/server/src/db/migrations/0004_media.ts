// SPDX-License-Identifier: AGPL-3.0-only
// Media (M3): what we know about a video or audio version (duration, rational frame rate, start
// timecode, codecs), as JSON so either producer (the uploader's browser or an admin's ffprobe)
// fills the same shape. Time anchors on threads (frame_start/end, time_start/end_ms) exist
// since 0002. Forward-only.
import type { Kysely } from 'kysely';
import type { Dialect } from '../index.js';

export async function up(db: Kysely<any>, _dialect: Dialect): Promise<void> {
  await db.schema.alterTable('proof_versions').addColumn('media_json', 'text').execute();
  // Thread lists on video sort by time.
  await db.schema
    .createIndex('threads_time_idx')
    .on('threads')
    .columns(['version_id', 'frame_start'])
    .execute();
}
