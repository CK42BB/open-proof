// SPDX-License-Identifier: AGPL-3.0-only
// In-app notifications, Web Push subscriptions and per-proof follow (PRD N-1, N-3, N-4).
// Adapted from Chat apps/server/src/modules/notifications/routes.ts @ 7a59d48.
import type { FastifyInstance } from 'fastify';
import {
  FollowInput,
  PushSubscriptionInput,
  ReadNotificationsInput,
  type Notification,
} from '@opensuite/proof-shared';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { HttpError } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { proofAccess } from '../proofs/access.js';
import { actorNames, toNotification } from './service.js';

export function notificationRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/notifications',
    summary: 'Your notifications, newest first, with the unread count',
    tags: ['notifications'],
    query: z.object({
      before: z.string().max(64).optional(),
      unread: z.enum(['true', 'false']).optional(),
    }),
    handler: async ({ user, query }): Promise<{ items: Notification[]; unread: number }> => {
      let q = ctx.db
        .selectFrom('notifications')
        .selectAll()
        .where('recipient_type', '=', 'user')
        .where('recipient_id', '=', user.id);
      if (query.before) q = q.where('id', '<', query.before);
      if (query.unread === 'true') q = q.where('read_at', 'is', null);
      const rows = await q.orderBy('id', 'desc').limit(50).execute();
      const names = await actorNames(ctx, rows);
      const unread = await ctx.db
        .selectFrom('notifications')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('recipient_type', '=', 'user')
        .where('recipient_id', '=', user.id)
        .where('read_at', 'is', null)
        .executeTakeFirst();
      return {
        items: rows.map((r) =>
          toNotification(r, names.get(`${r.actor_type}:${r.actor_id}`) ?? null),
        ),
        unread: Number(unread?.n ?? 0),
      };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/notifications/read',
    summary: 'Mark notifications read (all, or the given ids)',
    tags: ['notifications'],
    body: ReadNotificationsInput,
    handler: async ({ user, body }) => {
      let q = ctx.db
        .updateTable('notifications')
        .set({ read_at: nowIso() })
        .where('recipient_type', '=', 'user')
        .where('recipient_id', '=', user.id)
        .where('read_at', 'is', null);
      if (body.ids?.length) q = q.where('id', 'in', body.ids);
      await q.execute();
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/push/subscribe',
    scope: 'session',
    summary: 'Register a Web Push subscription for this browser',
    tags: ['notifications'],
    body: PushSubscriptionInput,
    handler: async ({ user, body }) => {
      if (!ctx.config.webPush)
        throw new HttpError(
          409,
          'push_off',
          'Notifications on devices aren’t turned on for this server',
        );
      await ctx.db
        .insertInto('push_subscriptions')
        .values({
          id: ulid(),
          user_id: user.id,
          endpoint: body.endpoint,
          p256dh: body.keys.p256dh,
          auth: body.keys.auth,
          created_at: nowIso(),
        })
        .onConflict((oc) =>
          oc
            .column('endpoint')
            .doUpdateSet({ user_id: user.id, p256dh: body.keys.p256dh, auth: body.keys.auth }),
        )
        .execute();
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/push/unsubscribe',
    scope: 'session',
    summary: 'Remove a Web Push subscription',
    tags: ['notifications'],
    body: z.object({ endpoint: z.string().max(2000) }),
    handler: async ({ user, body }) => {
      await ctx.db
        .deleteFrom('push_subscriptions')
        .where('endpoint', '=', body.endpoint)
        .where('user_id', '=', user.id)
        .execute();
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/follow',
    summary: 'Whether you follow a proof (its owner and commenters do, unless they unfollowed)',
    tags: ['notifications'],
    handler: async ({ params, principal, user }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      const ids = await followersOf(ctx, pa.proof.id, pa.proof.owner_id);
      return { following: ids.includes(user.id) };
    },
  });

  route(app, ctx, {
    method: 'PUT',
    url: '/proofs/:id/follow',
    summary: 'Follow or unfollow a proof (new versions and decisions)',
    tags: ['notifications'],
    body: FollowInput,
    handler: async ({ params, body, principal, user }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      await ctx.db
        .insertInto('proof_follows')
        .values({
          proof_id: pa.proof.id,
          user_id: user.id,
          following: body.following ? 1 : 0,
          created_at: nowIso(),
        })
        .onConflict((oc) =>
          oc.columns(['proof_id', 'user_id']).doUpdateSet({ following: body.following ? 1 : 0 }),
        )
        .execute();
      return { following: body.following };
    },
  });
}

/**
 * Who follows a proof: its owner and anyone who commented, unless they unfollowed, plus
 * anyone who followed it explicitly.
 */
export async function followersOf(ctx: Ctx, proofId: string, ownerId: string) {
  const explicit = await ctx.db
    .selectFrom('proof_follows')
    .select(['user_id', 'following'])
    .where('proof_id', '=', proofId)
    .execute();
  const off = new Set(explicit.filter((f) => !f.following).map((f) => f.user_id));
  const ids = new Set<string>([ownerId]);
  for (const f of explicit) if (f.following) ids.add(f.user_id);
  const authors = await ctx.db
    .selectFrom('threads')
    .innerJoin('comments', 'comments.thread_id', 'threads.root_id')
    .select('comments.author_id')
    .distinct()
    .where('threads.proof_id', '=', proofId)
    .where('comments.author_type', '=', 'user')
    .execute();
  for (const a of authors) ids.add(a.author_id);
  return [...ids].filter((id) => !off.has(id));
}
