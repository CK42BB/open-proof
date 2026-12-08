// SPDX-License-Identifier: AGPL-3.0-only
// Threads, comments and carry-forward (PRD §6.6). A thread row is one *placement* of a
// conversation on a version; the first placement is the root. Comments hang off the root, and
// status (open/resolved) is shared by every placement of the conversation, so resolving it on
// v3 resolves it everywhere. Carrying a thread to a new version adds a ghosted placement there.
import {
  pinFor,
  positionMayHaveChanged,
  seesInternal,
  type PrincipalType,
  type CarryItem,
  type Comment,
  type MediaInfo,
  type Shape,
  type Size,
  type Thread,
  type ThreadStatus,
  type ThreadVisibility,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type {
  CommentsTable,
  ProofsTable,
  ProofVersionsTable,
  ThreadsTable,
} from '../../db/schema.js';
import { badRequest, HttpError, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import type { Principal } from '../../lib/principal.js';
import { publishToProof } from '../../realtime/publish.js';
import { proofAccess, type ProofAccess } from '../proofs/access.js';
import { webhookEvents } from '../integrations/events.js';

type ProofRef = Pick<ProofsTable, 'id' | 'project_id'>;

export const toComment = (r: CommentsTable): Comment => ({
  id: r.id,
  threadId: r.thread_id,
  authorType: r.author_type as PrincipalType,
  authorId: r.author_id,
  body: r.deleted_at ? '' : r.body,
  editedAt: r.edited_at,
  deletedAt: r.deleted_at,
  createdAt: r.created_at,
});

export function toThread(r: ThreadsTable, comments: CommentsTable[]): Thread {
  return {
    id: r.id,
    rootId: r.root_id,
    proofId: r.proof_id,
    versionId: r.version_id,
    number: r.number,
    page: r.page,
    at: r.anchor_x === null || r.anchor_y === null ? null : { x: r.anchor_x, y: r.anchor_y },
    shape: json<Shape | null>(r.shape_json, null),
    frames:
      r.frame_start === null ? null : { start: r.frame_start, end: r.frame_end ?? r.frame_start },
    ms:
      r.time_start_ms === null
        ? null
        : { start: r.time_start_ms, end: r.time_end_ms ?? r.time_start_ms },
    color: r.color,
    visibility: r.visibility as ThreadVisibility,
    status: r.status as ThreadStatus,
    resolvedBy: r.resolved_by,
    resolvedAt: r.resolved_at,
    carriedFromId: r.carried_from_id,
    ghost: !!r.ghost,
    positionChanged: !!r.position_changed,
    authorType: r.author_type as PrincipalType,
    authorId: r.author_id,
    createdAt: r.created_at,
    comments: comments.map(toComment),
  };
}

/** Threads with their conversations, a handful of queries for any number of rows. */
export async function withComments(ctx: Ctx, rows: ThreadsTable[]): Promise<Thread[]> {
  if (!rows.length) return [];
  const roots = [...new Set(rows.map((r) => r.root_id))];
  const comments = await ctx.db
    .selectFrom('comments')
    .selectAll()
    .where('thread_id', 'in', roots)
    .orderBy('id')
    .execute();
  const byRoot = new Map<string, CommentsTable[]>();
  for (const c of comments) {
    const list = byRoot.get(c.thread_id) ?? [];
    list.push(c);
    byRoot.set(c.thread_id, list);
  }
  return rows.map((r) => toThread(r, byRoot.get(r.root_id) ?? []));
}

export async function threadDto(ctx: Ctx, id: string) {
  const row = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return (await withComments(ctx, [row]))[0]!;
}

/** Threads on a version that the caller may see (visibility applied in SQL, never later). */
export async function listThreads(ctx: Ctx, versionId: string, internal: boolean) {
  let q = ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('version_id', '=', versionId)
    .orderBy('number');
  if (!internal) q = q.where('visibility', '=', 'everyone');
  return withComments(ctx, await q.execute());
}

export interface ThreadContext extends ProofAccess {
  thread: ThreadsTable;
}

/** A thread the caller may see, or 404 (internal threads don't exist for guests). */
export async function threadAccess(
  ctx: Ctx,
  principal: Principal,
  id: string,
): Promise<ThreadContext> {
  const thread = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!thread) throw notFound('Thread');
  const pa = await proofAccess(ctx, principal, thread.proof_id).catch(() => {
    throw notFound('Thread');
  });
  if (thread.visibility !== 'everyone' && !seesInternal(pa.grant)) throw notFound('Thread');
  return { ...pa, thread };
}

/** Thread events: internal threads never reach guest connections. */
export async function publishThread(
  ctx: Ctx,
  proof: ProofRef,
  type: 'thread.created' | 'thread.updated',
  thread: Thread,
) {
  await publishToProof(
    ctx,
    proof,
    type,
    { thread },
    { internalOnly: thread.visibility !== 'everyone' },
  );
}

const isUniqueViolation = (err: unknown) =>
  /unique|duplicate key/i.test(String((err as Error)?.message ?? ''));

/** Insert a placement with the next number on its version (retrying a lost race). */
async function insertPlacement(
  ctx: Ctx,
  row: Omit<ThreadsTable, 'number'>,
  comment?: CommentsTable,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.db.transaction().execute(async (trx) => {
        const max = await trx
          .selectFrom('threads')
          .select((eb) => eb.fn.max('number').as('n'))
          .where('version_id', '=', row.version_id)
          .executeTakeFirst();
        const full: ThreadsTable = { ...row, number: Number(max?.n ?? 0) + 1 };
        await trx.insertInto('threads').values(full).execute();
        if (comment) await trx.insertInto('comments').values(comment).execute();
        return full;
      });
    } catch (err) {
      if (attempt < 5 && isUniqueViolation(err)) continue;
      throw err;
    }
  }
}

export interface NewThread {
  page: number;
  at: { x: number; y: number } | null;
  shape: Shape | null;
  frames?: { start: number; end: number } | null;
  ms?: { start: number; end: number } | null;
  color: number;
  visibility: ThreadVisibility;
  body: string;
}

/** Check a comment's time anchor against the version (PRD A-2). */
function checkTime(version: ProofVersionsTable, input: NewThread) {
  const frames = input.frames ?? null;
  const ms = input.ms ?? null;
  if (!frames && !ms) return;
  const media = json<MediaInfo | null>(version.media_json, null);
  if (!media)
    throw new HttpError(
      409,
      'not_ready',
      'This file is still being prepared. Comment on a moment once it plays.',
    );
  if (frames) {
    if (!media.hasVideo || !media.fpsNum) throw badRequest('Frame comments need a video');
    if (media.frameCount && frames.end >= media.frameCount)
      throw badRequest(`This video has ${media.frameCount} frames`);
  }
  if (ms && ms.end > media.durationMs + 1000)
    throw badRequest('That moment is past the end of the file');
}

export async function createThread(
  ctx: Ctx,
  author: { type: PrincipalType; id: string },
  version: ProofVersionsTable,
  proof: ProofRef,
  input: NewThread,
): Promise<Thread> {
  if (version.page_count > 0 && input.page >= version.page_count)
    throw badRequest(`This version has ${version.page_count} page(s)`);
  if (input.shape?.type === 'highlight' && version.format !== 'pdf')
    throw badRequest('Text highlights work on PDF pages only');
  checkTime(version, input);
  // A shape always has a pin; a pin without a shape is a point comment; neither is general.
  const at = input.shape ? (input.at ?? pinFor(input.shape, { x: 0.5, y: 0.5 })) : input.at;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const id = ulid();
  const now = nowIso();
  const row = await insertPlacement(
    ctx,
    {
      id,
      root_id: id,
      proof_id: version.proof_id,
      version_id: version.id,
      page: input.page,
      frame_start: input.frames?.start ?? null,
      frame_end: input.frames?.end ?? null,
      time_start_ms: input.ms?.start ?? null,
      time_end_ms: input.ms?.end ?? null,
      shape_json: input.shape && input.shape.type !== 'pin' ? JSON.stringify(input.shape) : null,
      anchor_x: at ? clamp(at.x) : null,
      anchor_y: at ? clamp(at.y) : null,
      color: input.color,
      visibility: input.visibility,
      status: 'open',
      resolved_by: null,
      resolved_at: null,
      carried_from_id: null,
      ghost: 0,
      position_changed: 0,
      author_type: author.type,
      author_id: author.id,
      created_at: now,
      updated_at: now,
      approximate: 0,
    },
    {
      id: ulid(),
      thread_id: id,
      author_type: author.type,
      author_id: author.id,
      body: input.body,
      edited_at: null,
      deleted_at: null,
      created_at: now,
    },
  );
  const thread = (await withComments(ctx, [row]))[0]!;
  await publishThread(ctx, proof, 'thread.created', thread);
  if (thread.comments[0]) await webhookEvents.comment(ctx, thread.comments[0].id);
  return thread;
}

/**
 * Publish every placement of a conversation (status and visibility show on every version).
 * When a conversation guests could see turns internal, guests are told it's gone (and nothing
 * else: internal conversations never produce guest events, not even their ids).
 */
export async function publishConversation(
  ctx: Ctx,
  proof: ProofRef,
  rootId: string,
  o: { hiddenFromGuests?: boolean } = {},
) {
  const rows = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('root_id', '=', rootId)
    .execute();
  for (const thread of await withComments(ctx, rows)) {
    await publishThread(ctx, proof, 'thread.updated', thread);
    if (o.hiddenFromGuests)
      for (const conn of ctx.hub.guestConnsFor(proof.id))
        ctx.hub.sendTo(conn, 'thread.deleted', {
          threadId: thread.id,
          proofId: thread.proofId,
          versionId: thread.versionId,
        });
  }
}

export async function setStatus(ctx: Ctx, rootId: string, status: ThreadStatus, userId: string) {
  const now = nowIso();
  const before = await ctx.db
    .selectFrom('threads')
    .select('status')
    .where('id', '=', rootId)
    .executeTakeFirst();
  await ctx.db
    .updateTable('threads')
    .set({
      status,
      resolved_by: status === 'resolved' ? userId : null,
      resolved_at: status === 'resolved' ? now : null,
      ghost: 0,
      updated_at: now,
    })
    .where('root_id', '=', rootId)
    .execute();
  if (status === 'resolved' && before?.status !== 'resolved')
    await webhookEvents.threadResolved(ctx, rootId, userId);
}

// ----- Carry-forward (PRD A-7) -----

async function previousReady(ctx: Ctx, v: ProofVersionsTable) {
  return ctx.db
    .selectFrom('proof_versions')
    .selectAll()
    .where('proof_id', '=', v.proof_id)
    .where('number', '<', v.number)
    .where('render_status', '=', 'ready')
    .orderBy('number', 'desc')
    .executeTakeFirst();
}

async function carryOne(
  ctx: Ctx,
  from: ThreadsTable,
  to: ProofVersionsTable,
  fromSizes: Size[],
  toSizes: Size[],
  fromVersion: ProofVersionsTable,
) {
  const page = Math.max(0, Math.min(from.page, Math.max(0, to.page_count - 1)));
  let changed = from.anchor_x !== null && positionMayHaveChanged(from.page, fromSizes, toSizes);
  // Time anchors: the same frame number means the same moment only if the frame rate and the
  // length didn't change. Otherwise the comment is carried, clamped, and flagged.
  let frames = { start: from.frame_start, end: from.frame_end };
  let ms = {
    start: from.time_start_ms,
    end: from.time_start_ms === null ? null : from.time_end_ms,
  };
  if (from.frame_start !== null || from.time_start_ms !== null) {
    const a = json<MediaInfo | null>(fromVersion.media_json, null);
    const b = json<MediaInfo | null>(to.media_json, null);
    if (
      !a ||
      !b ||
      a.fpsNum !== b.fpsNum ||
      a.fpsDen !== b.fpsDen ||
      Math.abs(a.durationMs - b.durationMs) > 0.01 * a.durationMs
    )
      changed = true;
    const lastFrame = b?.frameCount ? b.frameCount - 1 : null;
    if (lastFrame !== null && frames.start !== null)
      frames = {
        start: Math.min(frames.start, lastFrame),
        end: Math.min(frames.end ?? frames.start, lastFrame),
      };
    if (b && ms.start !== null)
      ms = {
        start: Math.min(ms.start, b.durationMs),
        end: Math.min(ms.end ?? ms.start, b.durationMs),
      };
  }
  const now = nowIso();
  return insertPlacement(ctx, {
    ...from,
    id: ulid(),
    version_id: to.id,
    page,
    frame_start: frames.start,
    frame_end: frames.end,
    time_start_ms: ms.start,
    time_end_ms: ms.end,
    carried_from_id: from.id,
    ghost: 1,
    position_changed: changed ? 1 : 0,
    created_at: now,
    updated_at: now,
  });
}

/**
 * When a version becomes ready, place every open conversation from the previous ready version
 * on it, ghosted, so nobody loses track of open feedback. The uploader then confirms, resolves
 * or leaves each one behind (applyCarry). Safe to run twice.
 */
export async function autoCarryForward(ctx: Ctx, versionId: string) {
  const to = await ctx.db
    .selectFrom('proof_versions')
    .selectAll()
    .where('id', '=', versionId)
    .executeTakeFirst();
  if (!to) return;
  const from = await previousReady(ctx, to);
  if (!from) return;
  const proof = await ctx.db
    .selectFrom('proofs')
    .select(['id', 'project_id'])
    .where('id', '=', to.proof_id)
    .executeTakeFirst();
  if (!proof) return;
  const open = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('version_id', '=', from.id)
    .where('status', '=', 'open')
    .orderBy('number')
    .execute();
  if (!open.length) return;
  const already = new Set(
    (
      await ctx.db.selectFrom('threads').select('root_id').where('version_id', '=', to.id).execute()
    ).map((r) => r.root_id),
  );
  const fromSizes = json<Size[]>(from.page_sizes_json, []);
  const toSizes = json<Size[]>(to.page_sizes_json, []);
  for (const t of open) {
    if (already.has(t.root_id)) continue;
    const row = await carryOne(ctx, t, to, fromSizes, toSizes, from);
    const thread = (await withComments(ctx, [row]))[0]!;
    await publishThread(ctx, proof, 'thread.created', thread);
  }
}

/** What the uploader reviews on a new version: last version's open (or carried) threads. */
export async function carryItems(ctx: Ctx, to: ProofVersionsTable) {
  const from = await previousReady(ctx, to);
  if (!from) return { fromVersionId: null, fromNumber: null, items: [] as CarryItem[] };
  const prev = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('version_id', '=', from.id)
    .orderBy('number')
    .execute();
  const here = await ctx.db
    .selectFrom('threads')
    .select(['id', 'root_id'])
    .where('version_id', '=', to.id)
    .execute();
  const carried = new Map(here.map((r) => [r.root_id, r.id]));
  const fromSizes = json<Size[]>(from.page_sizes_json, []);
  const toSizes = json<Size[]>(to.page_sizes_json, []);
  const relevant = prev.filter((t) => t.status === 'open' || carried.has(t.root_id));
  const threads = await withComments(ctx, relevant);
  return {
    fromVersionId: from.id,
    fromNumber: from.number,
    items: threads.map((thread, i) => ({
      thread,
      carriedId: carried.get(thread.rootId) ?? null,
      positionMayHaveChanged:
        relevant[i]!.anchor_x !== null && positionMayHaveChanged(thread.page, fromSizes, toSizes),
    })),
  };
}

export async function applyCarry(
  ctx: Ctx,
  userId: string,
  to: ProofVersionsTable,
  proof: ProofRef,
  items: Array<{ threadId: string; action: 'carry' | 'resolve' | 'leave' }>,
) {
  const from = await previousReady(ctx, to);
  if (!from) throw badRequest('There’s no earlier version to carry comments from');
  const fromSizes = json<Size[]>(from.page_sizes_json, []);
  const toSizes = json<Size[]>(to.page_sizes_json, []);
  for (const item of items) {
    const t = await ctx.db
      .selectFrom('threads')
      .selectAll()
      .where('id', '=', item.threadId)
      .where('version_id', '=', from.id)
      .executeTakeFirst();
    if (!t) throw notFound('Thread');
    const placed = await ctx.db
      .selectFrom('threads')
      .selectAll()
      .where('version_id', '=', to.id)
      .where('root_id', '=', t.root_id)
      .executeTakeFirst();
    if (item.action === 'carry') {
      if (!placed) {
        if (t.status !== 'open') await setStatus(ctx, t.root_id, 'open', userId);
        const row = await carryOne(ctx, { ...t, status: 'open' }, to, fromSizes, toSizes, from);
        const thread = (await withComments(ctx, [row]))[0]!;
        await publishThread(ctx, proof, 'thread.created', thread);
      }
    } else if (item.action === 'resolve') {
      await setStatus(ctx, t.root_id, 'resolved', userId);
      await publishConversation(ctx, proof, t.root_id);
    } else if (placed) {
      await ctx.db.deleteFrom('threads').where('id', '=', placed.id).execute();
      await publishToProof(
        ctx,
        proof,
        'thread.deleted',
        { threadId: placed.id, proofId: to.proof_id, versionId: to.id },
        { internalOnly: placed.visibility !== 'everyone' },
      );
    }
  }
  return carryItems(ctx, to);
}
