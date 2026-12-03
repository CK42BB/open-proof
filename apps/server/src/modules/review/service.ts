// SPDX-License-Identifier: AGPL-3.0-only
// Threads, comments and carry-forward (PRD §6.6). A thread row is one *placement* of a
// conversation on a version; the first placement is the root. Comments hang off the root, and
// status (open/resolved) is shared by every placement of the conversation, so resolving it on
// v3 resolves it everywhere. Carrying a thread to a new version adds a ghosted placement there.
import {
  pinFor,
  positionMayHaveChanged,
  type CarryItem,
  type Comment,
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
  ProofVersionsTable,
  ThreadsTable,
  UsersTable,
} from '../../db/schema.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import { publishToProject } from '../../realtime/publish.js';
import { proofFor, type ProofContext } from '../proofs/service.js';

export const toComment = (r: CommentsTable): Comment => ({
  id: r.id,
  threadId: r.thread_id,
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
    color: r.color,
    visibility: r.visibility as ThreadVisibility,
    status: r.status as ThreadStatus,
    resolvedBy: r.resolved_by,
    resolvedAt: r.resolved_at,
    carriedFromId: r.carried_from_id,
    ghost: !!r.ghost,
    positionChanged: !!r.position_changed,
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

export async function listThreads(ctx: Ctx, versionId: string) {
  const rows = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('version_id', '=', versionId)
    .orderBy('number')
    .execute();
  return withComments(ctx, rows);
}

export interface ThreadContext extends ProofContext {
  thread: ThreadsTable;
}

export async function threadFor(ctx: Ctx, user: UsersTable, id: string): Promise<ThreadContext> {
  const thread = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!thread) throw notFound('Thread');
  const pc = await proofFor(ctx, user, thread.proof_id).catch(() => {
    throw notFound('Thread');
  });
  return { ...pc, thread };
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
  color: number;
  visibility: ThreadVisibility;
  body: string;
}

export async function createThread(
  ctx: Ctx,
  user: UsersTable,
  version: ProofVersionsTable,
  projectId: string,
  input: NewThread,
): Promise<Thread> {
  if (version.page_count > 0 && input.page >= version.page_count)
    throw badRequest(`This version has ${version.page_count} page(s)`);
  if (input.shape?.type === 'highlight' && version.format !== 'pdf')
    throw badRequest('Text highlights work on PDF pages only');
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
      frame_start: null,
      frame_end: null,
      time_start_ms: null,
      time_end_ms: null,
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
      author_id: user.id,
      created_at: now,
      updated_at: now,
    },
    {
      id: ulid(),
      thread_id: id,
      author_id: user.id,
      body: input.body,
      edited_at: null,
      deleted_at: null,
      created_at: now,
    },
  );
  const thread = (await withComments(ctx, [row]))[0]!;
  await publishToProject(ctx, projectId, 'thread.created', { thread });
  return thread;
}

/** Publish every placement of a conversation (status changes show on every version). */
export async function publishConversation(ctx: Ctx, projectId: string, rootId: string) {
  const rows = await ctx.db
    .selectFrom('threads')
    .selectAll()
    .where('root_id', '=', rootId)
    .execute();
  for (const thread of await withComments(ctx, rows))
    await publishToProject(ctx, projectId, 'thread.updated', { thread });
}

export async function setStatus(ctx: Ctx, rootId: string, status: ThreadStatus, userId: string) {
  const now = nowIso();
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
) {
  const page = Math.max(0, Math.min(from.page, Math.max(0, to.page_count - 1)));
  const changed = from.anchor_x !== null && positionMayHaveChanged(from.page, fromSizes, toSizes);
  const now = nowIso();
  return insertPlacement(ctx, {
    ...from,
    id: ulid(),
    version_id: to.id,
    page,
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
    .select('project_id')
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
    const row = await carryOne(ctx, t, to, fromSizes, toSizes);
    const thread = (await withComments(ctx, [row]))[0]!;
    await publishToProject(ctx, proof.project_id, 'thread.created', { thread });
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
  user: UsersTable,
  to: ProofVersionsTable,
  projectId: string,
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
        if (t.status !== 'open') await setStatus(ctx, t.root_id, 'open', user.id);
        const row = await carryOne(ctx, { ...t, status: 'open' }, to, fromSizes, toSizes);
        const thread = (await withComments(ctx, [row]))[0]!;
        await publishToProject(ctx, projectId, 'thread.created', { thread });
      }
    } else if (item.action === 'resolve') {
      await setStatus(ctx, t.root_id, 'resolved', user.id);
      await publishConversation(ctx, projectId, t.root_id);
    } else if (placed) {
      await ctx.db.deleteFrom('threads').where('id', '=', placed.id).execute();
      await publishToProject(ctx, projectId, 'thread.deleted', {
        threadId: placed.id,
        proofId: to.proof_id,
        versionId: to.id,
      });
    }
  }
  return carryItems(ctx, to);
}
