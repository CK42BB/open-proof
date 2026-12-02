// SPDX-License-Identifier: AGPL-3.0-only
// Threads, comments and carry-forward endpoints (PRD §6.6).
import type { FastifyInstance } from 'fastify';
import {
  canCarryForward,
  canComment,
  canDeleteComment,
  canEditComment,
  canEditThread,
  CarryForwardInput,
  CreateCommentInput,
  CreateThreadInput,
  UpdateCommentInput,
  UpdateThreadInput,
  type CarryItem,
  type Comment,
  type Thread,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { publishToProject } from '../../realtime/publish.js';
import { audit } from '../admin/audit.js';
import { proofFor, versionFor } from '../proofs/service.js';
import {
  applyCarry,
  carryItems,
  createThread,
  listThreads,
  publishConversation,
  setStatus,
  threadDto,
  threadFor,
  toComment,
} from './service.js';

const commentRef = (deleted: string | null, authorId: string) => ({ authorId, deleted: !!deleted });

export function reviewRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/versions/:id/threads',
    summary: 'Threads on a version, with their comments',
    tags: ['review'],
    handler: async ({ params, user }): Promise<{ items: Thread[] }> => {
      const vc = await versionFor(ctx, user, params.id!);
      return { items: await listThreads(ctx, vc.version.id) };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/versions/:id/threads',
    summary: 'Start a thread: a pin or a shape on a page, or a general comment',
    tags: ['review'],
    body: CreateThreadInput,
    rateLimit: { max: 120, timeWindow: '1 minute' },
    handler: async ({ params, body, user }): Promise<Thread> => {
      const vc = await versionFor(ctx, user, params.id!);
      if (!canComment(vc.actor, vc.access))
        throw forbidden(
          vc.access.archived
            ? 'This project is archived'
            : 'You can view this proof but not comment on it',
        );
      return createThread(ctx, user, vc.version, vc.proof.project_id, body);
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/threads/:id',
    summary: 'Resolve or reopen a thread, change its visibility, color or position',
    tags: ['review'],
    body: UpdateThreadInput,
    handler: async ({ params, body, user }): Promise<Thread> => {
      const tc = await threadFor(ctx, user, params.id!);
      const editsPlacement =
        body.visibility !== undefined ||
        body.at !== undefined ||
        body.shape !== undefined ||
        body.color !== undefined;
      if (!canComment(tc.actor, tc.access)) throw forbidden();
      if (editsPlacement && !canEditThread(tc.actor, { authorId: tc.thread.author_id }, tc.access))
        throw forbidden('Only the author or a project manager can change this thread');
      const patch: Record<string, string | number | null> = {};
      if (body.at) {
        patch.anchor_x = body.at.x;
        patch.anchor_y = body.at.y;
        patch.position_changed = 0;
      }
      if (body.shape !== undefined)
        patch.shape_json =
          body.shape && body.shape.type !== 'pin' ? JSON.stringify(body.shape) : null;
      if (body.color !== undefined) patch.color = body.color;
      if (Object.keys(patch).length) {
        patch.ghost = 0;
        patch.updated_at = nowIso();
        await ctx.db.updateTable('threads').set(patch).where('id', '=', tc.thread.id).execute();
      }
      // Visibility and status belong to the conversation, so every placement changes.
      if (body.visibility !== undefined)
        await ctx.db
          .updateTable('threads')
          .set({ visibility: body.visibility, updated_at: nowIso() })
          .where('root_id', '=', tc.thread.root_id)
          .execute();
      if (body.status !== undefined && body.status !== tc.thread.status)
        await setStatus(ctx, tc.thread.root_id, body.status, user.id);
      if (body.status !== undefined || body.visibility !== undefined)
        await publishConversation(ctx, tc.proof.project_id, tc.thread.root_id);
      else if (Object.keys(patch).length) {
        const thread = await threadDto(ctx, tc.thread.id);
        await publishToProject(ctx, tc.proof.project_id, 'thread.updated', { thread });
      }
      return threadDto(ctx, tc.thread.id);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/threads/:id/comments',
    summary: 'Reply to a thread',
    tags: ['review'],
    body: CreateCommentInput,
    rateLimit: { max: 240, timeWindow: '1 minute' },
    handler: async ({ params, body, user }): Promise<Comment> => {
      const tc = await threadFor(ctx, user, params.id!);
      if (!canComment(tc.actor, tc.access)) throw forbidden();
      const row = {
        id: ulid(),
        thread_id: tc.thread.root_id,
        author_id: user.id,
        body: body.body,
        edited_at: null,
        deleted_at: null,
        created_at: nowIso(),
      };
      await ctx.db.insertInto('comments').values(row).execute();
      // Replying to a carried placement confirms it: it stops being ghosted.
      if (tc.thread.ghost) {
        await ctx.db
          .updateTable('threads')
          .set({ ghost: 0 })
          .where('id', '=', tc.thread.id)
          .execute();
        await publishToProject(ctx, tc.proof.project_id, 'thread.updated', {
          thread: await threadDto(ctx, tc.thread.id),
        });
      }
      const comment = toComment(row);
      await publishToProject(ctx, tc.proof.project_id, 'comment.created', {
        comment,
        proofId: tc.proof.id,
      });
      return comment;
    },
  });

  async function commentFor(id: string, userId: Parameters<typeof proofFor>[1]) {
    const c = await ctx.db
      .selectFrom('comments')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!c) throw notFound('Comment');
    const root = await ctx.db
      .selectFrom('threads')
      .select('proof_id')
      .where('id', '=', c.thread_id)
      .executeTakeFirst();
    if (!root) throw notFound('Comment');
    const pc = await proofFor(ctx, userId, root.proof_id).catch(() => {
      throw notFound('Comment');
    });
    return { c, pc };
  }

  route(app, ctx, {
    method: 'PATCH',
    url: '/comments/:id',
    summary: 'Edit your comment (earlier text is kept; the comment shows as edited)',
    tags: ['review'],
    body: UpdateCommentInput,
    handler: async ({ params, body, user }): Promise<Comment> => {
      const { c, pc } = await commentFor(params.id!, user);
      if (!canEditComment(pc.actor, commentRef(c.deleted_at, c.author_id), pc.access))
        throw forbidden('You can only edit your own comments');
      const now = nowIso();
      await ctx.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('comment_revisions')
          .values({ comment_id: c.id, body: c.body, edited_at: now })
          .execute();
        await trx
          .updateTable('comments')
          .set({ body: body.body, edited_at: now })
          .where('id', '=', c.id)
          .execute();
      });
      const comment = toComment({ ...c, body: body.body, edited_at: now });
      await publishToProject(ctx, pc.proof.project_id, 'comment.updated', {
        comment,
        proofId: pc.proof.id,
      });
      return comment;
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/comments/:id',
    summary: 'Delete a comment (a "deleted" marker stays so the conversation still reads)',
    tags: ['review'],
    handler: async ({ params, user, ip }) => {
      const { c, pc } = await commentFor(params.id!, user);
      if (!canDeleteComment(pc.actor, commentRef(c.deleted_at, c.author_id), pc.access))
        throw forbidden('You can only delete your own comments');
      const now = nowIso();
      await ctx.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('comment_revisions')
          .values({ comment_id: c.id, body: c.body, edited_at: now })
          .execute();
        await trx
          .updateTable('comments')
          .set({ deleted_at: now, body: '' })
          .where('id', '=', c.id)
          .execute();
      });
      if (c.author_id !== user.id)
        await audit(ctx, {
          actorId: user.id,
          action: 'comment.delete',
          targetType: 'comment',
          targetId: c.id,
          ip,
        });
      const comment = toComment({ ...c, body: '', deleted_at: now });
      await publishToProject(ctx, pc.proof.project_id, 'comment.updated', {
        comment,
        proofId: pc.proof.id,
      });
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/versions/:id/carry-forward',
    summary: 'Open threads from the previous version, and whether each was carried to this one',
    tags: ['review'],
    handler: async ({
      params,
      user,
    }): Promise<{
      fromVersionId: string | null;
      fromNumber: number | null;
      items: CarryItem[];
    }> => {
      const vc = await versionFor(ctx, user, params.id!);
      return carryItems(ctx, vc.version);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/versions/:id/carry-forward',
    summary: 'Carry, resolve or leave behind each open thread from the previous version',
    tags: ['review'],
    body: CarryForwardInput,
    handler: async ({ params, body, user }) => {
      const vc = await versionFor(ctx, user, params.id!);
      if (!canCarryForward(vc.actor, { uploadedBy: vc.version.uploaded_by }, vc.access))
        throw forbidden(
          'Only the person who uploaded this version or a project manager can do this',
        );
      return applyCarry(ctx, user, vc.version, vc.proof.project_id, body.items);
    },
  });
}
