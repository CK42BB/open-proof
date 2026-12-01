// SPDX-License-Identifier: AGPL-3.0-only
import type { FastifyInstance } from 'fastify';
import { UpdateProfileInput, type Me } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { route } from '../../lib/route.js';
import { preferencesOf, publishUser, toMe } from './service.js';

export function userRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/me',
    summary: 'The signed-in user and the organization settings',
    tags: ['users'],
    twoFactorExempt: true,
    handler: async ({ user }) => ({ me: toMe(user), settings: ctx.settings.public() }),
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/me',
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
