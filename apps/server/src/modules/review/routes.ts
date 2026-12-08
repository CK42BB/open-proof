// SPDX-License-Identifier: AGPL-3.0-only
// Threads, comments and carry-forward endpoints (PRD §6.6). Guests reach the read, start-thread,
// reply and own-comment routes; everything is decided by the caller's proof grant, and internal
// threads simply don't exist for guests (404).
import type { FastifyInstance } from 'fastify';
import {
  canCarryForward,
  canCommentOn,
  canDeleteCommentAs,
  canEditOwnComment,
  canTriageThreads,
  CarryForwardInput,
  CreateCommentInput,
  CreateThreadInput,
  seesInternal,
  UpdateCommentInput,
  UpdateThreadInput,
  type CarryItem,
  type Comment,
  type Thread,
  type ThreadVisibility,
} from '@opensuite/proof-shared';
import { noteActivity, touchProject } from '../activity/service.js';
import { indexComment, reindexThreadVisibility } from '../search/service.js';
import type { Ctx } from '../../context.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import type { Principal } from '../../lib/principal.js';
import { route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { publishToProof } from '../../realtime/publish.js';
import { audit } from '../admin/audit.js';
import { notifyPeople, type PrincipalRef } from '../notifications/service.js';
import { proofAccess, versionAccess, type ProofAccess } from '../proofs/access.js';
import { logLinkEvent } from '../sharing/service.js';
import { peopleOn } from '../workflow/routes.js';
import { publishReview } from '../workflow/service.js';
import {
  applyCarry,
  carryItems,
  createThread,
  listThreads,
  publishConversation,
  publishThread,
  setStatus,
  threadAccess,
  threadDto,
  toComment,
} from './service.js';
import { webhookEvents } from '../integrations/events.js';

const isOrgAdmin = (p: Principal) =>
  p.type === 'user' && (p.user.role === 'owner' || p.user.role === 'admin');

function commentDenied(pa: ProofAccess, visibility: ThreadVisibility) {
  if (pa.grant.archived) return forbidden('This project is archived');
  if (pa.grant.locked)
    return forbidden('This proof is approved and locked, so it can’t take new comments');
  if (pa.principal.type === 'guest' && visibility === 'internal')
    return forbidden('Guests can only post comments everyone can see');
  if (pa.principal.type === 'guest' && pa.grant.link && !pa.grant.verified)
    return forbidden('Confirm your email address before you comment');
  return forbidden('You can view this proof but not comment on it');
}

export function reviewRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Check mentions against what the author may see; internal threads can't mention guests. */
  async function checkMentions(
    pa: ProofAccess,
    visibility: ThreadVisibility,
    mentions: PrincipalRef[],
  ) {
    if (!mentions.length) return [];
    const visible = new Set((await peopleOn(ctx, pa)).map((p) => `${p.type}:${p.id}`));
    for (const m of mentions) {
      if (!visible.has(`${m.type}:${m.id}`))
        throw badRequest('You can only mention people on this proof');
      if (visibility === 'internal' && m.type === 'guest')
        throw badRequest('Guests can’t see internal comments, so they can’t be mentioned in one');
    }
    return mentions;
  }

  /** Mentions (sent at once) and replies (to others in the conversation, via the digest). */
  async function notifyComment(
    pa: ProofAccess,
    rootId: string,
    visibility: ThreadVisibility,
    commentId: string,
    body: string,
    mentions: PrincipalRef[],
    isReply: boolean,
  ) {
    const actor = { type: pa.principal.type, id: pa.principal.id };
    const name =
      pa.principal.type === 'user'
        ? pa.principal.user.display_name
        : (pa.principal.guest?.name ?? 'A reviewer');
    const text = body.length > 140 ? `${body.slice(0, 139)}…` : body;
    const url = `/proofs/${pa.proof.id}?thread=${rootId}`;
    if (mentions.length) {
      await ctx.db
        .insertInto('comment_mentions')
        .values(
          mentions.map((m) => ({
            comment_id: commentId,
            principal_type: m.type,
            principal_id: m.id,
          })),
        )
        .onConflict((oc) => oc.doNothing())
        .execute();
      await notifyPeople(ctx, mentions, {
        kind: 'mention',
        proofId: pa.proof.id,
        threadId: rootId,
        actor,
        title: `${name} mentioned you on ${pa.proof.name}`,
        text,
        url,
        urgent: true,
      });
    }
    if (!isReply) return;
    let q = ctx.db
      .selectFrom('comments')
      .select(['author_type', 'author_id'])
      .distinct()
      .where('thread_id', '=', rootId)
      .where('deleted_at', 'is', null);
    if (visibility !== 'everyone') q = q.where('author_type', '=', 'user');
    const mentioned = new Set(mentions.map((m) => `${m.type}:${m.id}`));
    const others = (await q.execute())
      .map((r) => ({ type: r.author_type as PrincipalRef['type'], id: r.author_id }))
      .filter((r) => !mentioned.has(`${r.type}:${r.id}`));
    await notifyPeople(ctx, others, {
      kind: 'reply',
      proofId: pa.proof.id,
      threadId: rootId,
      actor,
      title: `${name} replied on ${pa.proof.name}`,
      text,
      url,
      urgent: false,
    });
  }

  route(app, ctx, {
    method: 'GET',
    url: '/versions/:id/threads',
    summary: 'Threads on a version, with their comments (guests: only everyone-visible threads)',
    tags: ['review'],
    guests: true,
    handler: async ({ params, principal }): Promise<{ items: Thread[] }> => {
      const vc = await versionAccess(ctx, principal, params.id!);
      return { items: await listThreads(ctx, vc.version.id, seesInternal(vc.grant)) };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/versions/:id/threads',
    scope: 'comments:write',
    summary: 'Start a thread: a pin or a shape on a page, or a general comment',
    tags: ['review'],
    guests: true,
    body: CreateThreadInput,
    rateLimit: { max: 120, timeWindow: '1 minute' },
    handler: async ({ params, body, principal, ip }): Promise<Thread> => {
      const vc = await versionAccess(ctx, principal, params.id!);
      if (!canCommentOn(vc.grant, body.visibility)) throw commentDenied(vc, body.visibility);
      const mentions = await checkMentions(vc, body.visibility, body.mentions);
      const thread = await createThread(
        ctx,
        { type: principal.type, id: principal.id },
        vc.version,
        vc.proof,
        body,
      );
      if (principal.type === 'guest' && principal.link)
        await logLinkEvent(ctx, principal.link.id, 'comment', {
          guestId: principal.id,
          proofId: vc.proof.id,
          ip,
        });
      await indexComment(ctx.db, thread.comments[0]!.id);
      await noteActivity(ctx, {
        projectId: vc.proof.project_id,
        proofId: vc.proof.id,
        actor: { type: principal.type, id: principal.id },
        type: 'thread.created',
        data: { number: thread.number, visibility: body.visibility, version: vc.version.number },
      });
      await notifyComment(
        vc,
        thread.rootId,
        body.visibility,
        thread.comments[0]!.id,
        body.body,
        mentions,
        false,
      );
      return thread;
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/threads/:id',
    scope: 'comments:write',
    summary: 'Resolve or reopen a thread, change its visibility, color or position',
    tags: ['review'],
    body: UpdateThreadInput,
    handler: async ({ params, body, principal, user }): Promise<Thread> => {
      const tc = await threadAccess(ctx, principal, params.id!);
      const editsPlacement =
        body.visibility !== undefined ||
        body.at !== undefined ||
        body.shape !== undefined ||
        body.color !== undefined;
      if (!canTriageThreads(tc.grant)) throw forbidden();
      if (
        editsPlacement &&
        !(tc.thread.author_type === 'user' && tc.thread.author_id === user.id) &&
        tc.grant.projectRole !== 'manager'
      )
        throw forbidden('Only the author or a project manager can change this thread');
      if (body.visibility === 'internal' && tc.thread.visibility === 'everyone') {
        // A conversation a guest took part in can't be hidden from them.
        const guestComment = await ctx.db
          .selectFrom('comments')
          .select('id')
          .where('thread_id', '=', tc.thread.root_id)
          .where('author_type', '=', 'guest')
          .executeTakeFirst();
        if (guestComment)
          throw forbidden(
            'A guest has commented in this thread, so it has to stay visible to everyone',
          );
      }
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
      if (body.visibility !== undefined)
        await reindexThreadVisibility(ctx.db, tc.thread.root_id, body.visibility);
      if (body.status !== undefined && body.status !== tc.thread.status) {
        await setStatus(ctx, tc.thread.root_id, body.status, user.id);
        await noteActivity(ctx, {
          projectId: tc.proof.project_id,
          proofId: tc.proof.id,
          actor: { type: 'user', id: user.id },
          type: body.status === 'resolved' ? 'thread.resolved' : 'thread.reopened',
          data: { number: tc.thread.number },
        });
      }
      if (body.status !== undefined || body.visibility !== undefined) {
        await publishConversation(ctx, tc.proof, tc.thread.root_id, {
          hiddenFromGuests: body.visibility === 'internal' && tc.thread.visibility === 'everyone',
        });
        // Open-comment counts feed the decision guard and the review panel.
        await publishReview(ctx, tc.proof.id);
      } else if (Object.keys(patch).length) {
        await publishThread(ctx, tc.proof, 'thread.updated', await threadDto(ctx, tc.thread.id));
      }
      return threadDto(ctx, tc.thread.id);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/threads/:id/comments',
    scope: 'comments:write',
    summary: 'Reply to a thread',
    tags: ['review'],
    guests: true,
    body: CreateCommentInput,
    rateLimit: { max: 240, timeWindow: '1 minute' },
    handler: async ({ params, body, principal, ip }): Promise<Comment> => {
      const tc = await threadAccess(ctx, principal, params.id!);
      const visibility = tc.thread.visibility as ThreadVisibility;
      if (!canCommentOn(tc.grant, visibility)) throw commentDenied(tc, visibility);
      const mentions = await checkMentions(tc, visibility, body.mentions);
      const row = {
        id: ulid(),
        thread_id: tc.thread.root_id,
        author_type: principal.type,
        author_id: principal.id,
        body: body.body,
        edited_at: null,
        deleted_at: null,
        created_at: nowIso(),
      };
      await ctx.db.insertInto('comments').values(row).execute();
      await indexComment(ctx.db, row.id);
      await touchProject(ctx.db, tc.proof.project_id);
      // Replying to a carried placement confirms it: it stops being ghosted.
      if (tc.thread.ghost) {
        await ctx.db
          .updateTable('threads')
          .set({ ghost: 0 })
          .where('id', '=', tc.thread.id)
          .execute();
        await publishThread(ctx, tc.proof, 'thread.updated', await threadDto(ctx, tc.thread.id));
      }
      const comment = toComment(row);
      await webhookEvents.comment(ctx, row.id);
      await publishToProof(
        ctx,
        tc.proof,
        'comment.created',
        { comment, proofId: tc.proof.id },
        { internalOnly: visibility !== 'everyone' },
      );
      if (principal.type === 'guest' && principal.link)
        await logLinkEvent(ctx, principal.link.id, 'comment', {
          guestId: principal.id,
          proofId: tc.proof.id,
          ip,
        });
      await notifyComment(tc, tc.thread.root_id, visibility, row.id, body.body, mentions, true);
      return comment;
    },
  });

  async function commentAccess(id: string, principal: Principal) {
    const c = await ctx.db
      .selectFrom('comments')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!c) throw notFound('Comment');
    const root = await ctx.db
      .selectFrom('threads')
      .select(['proof_id', 'visibility'])
      .where('id', '=', c.thread_id)
      .executeTakeFirst();
    if (!root) throw notFound('Comment');
    const pa = await proofAccess(ctx, principal, root.proof_id).catch(() => {
      throw notFound('Comment');
    });
    if (root.visibility !== 'everyone' && !seesInternal(pa.grant)) throw notFound('Comment');
    const mine = c.author_type === principal.type && c.author_id === principal.id;
    return { c, pa, mine, visibility: root.visibility as ThreadVisibility };
  }

  route(app, ctx, {
    method: 'PATCH',
    url: '/comments/:id',
    scope: 'comments:write',
    summary: 'Edit your comment (earlier text is kept; the comment shows as edited)',
    tags: ['review'],
    guests: true,
    body: UpdateCommentInput,
    handler: async ({ params, body, principal }): Promise<Comment> => {
      const { c, pa, mine, visibility } = await commentAccess(params.id!, principal);
      if (!canEditOwnComment(pa.grant, { mine, deleted: !!c.deleted_at }, visibility))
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
      await indexComment(ctx.db, c.id);
      const comment = toComment({ ...c, body: body.body, edited_at: now });
      await publishToProof(
        ctx,
        pa.proof,
        'comment.updated',
        { comment, proofId: pa.proof.id },
        { internalOnly: visibility !== 'everyone' },
      );
      return comment;
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/comments/:id',
    scope: 'comments:write',
    summary: 'Delete a comment (a "deleted" marker stays so the conversation still reads)',
    tags: ['review'],
    guests: true,
    handler: async ({ params, principal, ip }) => {
      const { c, pa, mine, visibility } = await commentAccess(params.id!, principal);
      if (
        !canDeleteCommentAs(
          pa.grant,
          { mine, deleted: !!c.deleted_at },
          visibility,
          isOrgAdmin(principal),
        )
      )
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
      await indexComment(ctx.db, c.id);
      if (!mine)
        await audit(ctx, {
          actorId: principal.type === 'user' ? principal.id : null,
          action: 'comment.delete',
          targetType: 'comment',
          targetId: c.id,
          ip,
        });
      const comment = toComment({ ...c, body: '', deleted_at: now });
      await publishToProof(
        ctx,
        pa.proof,
        'comment.updated',
        { comment, proofId: pa.proof.id },
        { internalOnly: visibility !== 'everyone' },
      );
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/versions/:id/carry-forward',
    summary: 'Open threads from the previous version, and whether each was carried to this one',
    tags: ['review'],
    handler: async ({
      params,
      principal,
    }): Promise<{
      fromVersionId: string | null;
      fromNumber: number | null;
      items: CarryItem[];
    }> => {
      const vc = await versionAccess(ctx, principal, params.id!);
      if (!seesInternal(vc.grant)) throw notFound('Version');
      return carryItems(ctx, vc.version);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/versions/:id/carry-forward',
    scope: 'comments:write',
    summary: 'Carry, resolve or leave behind each open thread from the previous version',
    tags: ['review'],
    body: CarryForwardInput,
    handler: async ({ params, body, user, principal }) => {
      const vc = await versionAccess(ctx, principal, params.id!);
      if (
        !vc.projectAccess ||
        !canCarryForward(
          { id: user.id, role: user.role as never, deactivated: !!user.deactivated_at },
          { uploadedBy: vc.version.uploaded_by },
          vc.projectAccess,
        )
      )
        throw forbidden(
          'Only the person who uploaded this version or a project manager can do this',
        );
      return applyCarry(ctx, user.id, vc.version, vc.proof, body.items);
    },
  });
}
