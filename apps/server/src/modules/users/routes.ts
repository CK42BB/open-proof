// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { UpdateProfileInput, type FirstReview, type Me, type User } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { preferencesOf, publishUser, toMe, toUser } from './service.js';

export function userRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/users',
    summary: 'The people directory: everyone in the organization (names, roles, avatars)',
    tags: ['users'],
    handler: async (): Promise<{ items: User[] }> => {
      const rows = await ctx.db.selectFrom('users').selectAll().orderBy('display_name').execute();
      return { items: rows.map(toUser) };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/me',
    summary: 'The signed-in user and the organization settings',
    tags: ['users'],
    twoFactorExempt: true,
    handler: async ({ user }) => ({ me: toMe(user), settings: ctx.settings.public() }),
  });

  route(app, ctx, {
    method: 'GET',
    url: '/me/first-review',
    summary:
      'Your progress through the first-review checklist: upload, invite a reviewer, comment, decide',
    tags: ['users'],
    handler: async ({ user }): Promise<FirstReview> => {
      const s = ctx.settings.get();
      // What the sample project did as the owner doesn't count: only what came after it.
      const since = s.sampleMadeAt ?? '';
      const mark = since ? ulid(Date.parse(since)).slice(0, 10) + '0'.repeat(16) : '';
      const any = async (q: Promise<unknown>) => !!(await q);
      const [uploaded, invited, commented, decided] = await Promise.all([
        any(
          ctx.db
            .selectFrom('proof_versions')
            .select('id')
            .where('uploaded_by', '=', user.id)
            .where('id', '>', mark)
            .executeTakeFirst(),
        ),
        any(
          ctx.db
            .selectFrom('participants')
            .select('proof_id')
            .where('invited_by', '=', user.id)
            .where('invited_at', '>', since)
            .executeTakeFirst(),
        ),
        any(
          ctx.db
            .selectFrom('comments')
            .select('id')
            .where('author_type', '=', 'user')
            .where('author_id', '=', user.id)
            .where('created_at', '>', since)
            .executeTakeFirst(),
        ),
        any(
          ctx.db
            .selectFrom('decisions')
            .select('id')
            .where((eb) =>
              eb.or([
                eb('recorded_by_user_id', '=', user.id),
                eb.and([eb('principal_type', '=', 'user'), eb('principal_id', '=', user.id)]),
              ]),
            )
            .where('created_at', '>', since)
            .executeTakeFirst(),
        ),
      ]);
      // Point at the sample banner only for people who can open it (its project's members).
      const sample = s.sampleProofId
        ? await ctx.db
            .selectFrom('proofs')
            .innerJoin('project_members', 'project_members.project_id', 'proofs.project_id')
            .select('proofs.id')
            .where('proofs.id', '=', s.sampleProofId)
            .where('project_members.user_id', '=', user.id)
            .executeTakeFirst()
        : undefined;
      return { uploaded, invited, commented, decided, sampleProofId: sample?.id ?? null };
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/me',
    scope: 'session',
    summary: 'Update your profile and preferences',
    tags: ['users'],
    body: UpdateProfileInput,
    twoFactorExempt: true,
    handler: async ({ body, user }): Promise<Me> => {
      const patch: Record<string, string> = {};
      if (body.displayName !== undefined) patch.display_name = body.displayName;
      if (body.timezone !== undefined) patch.timezone = body.timezone;
      if (body.preferences)
        patch.preferences = JSON.stringify({ ...preferencesOf(user), ...body.preferences });
      if (Object.keys(patch).length)
        await ctx.db.updateTable('users').set(patch).where('id', '=', user.id).execute();
      return toMe(await publishUser(ctx, user.id));
    },
  });
}
