// SPDX-License-Identifier: AGPL-3.0-only
// Personal API tokens and bot accounts with scoped tokens (PRD I-3, ADR 0015).
// Shape follows Chat apps/server/src/modules/integrations/routes.ts @ f8ce681; scopes are Proof's.
// A token is shown once; only its SHA-256 is stored. Tokens never create tokens.
import type { FastifyInstance } from 'fastify';
import { product } from '@opensuite/brand';
import {
  canGrantScopes,
  CreateBotInput,
  CreateTokenInput,
  UpdateBotInput,
  type ApiScope,
  type ApiToken,
  type Bot,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { ApiTokensTable, UsersTable } from '../../db/schema.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { DAY, isoIn, nowIso } from '../../lib/time.js';
import { audit } from '../admin/audit.js';
import { normalizeScopes } from '../auth/sessions.js';
import { actorOf } from '../projects/service.js';
import { publishUser, toUser } from '../users/service.js';

export function toToken(t: ApiTokensTable, secret?: string): ApiToken {
  return {
    id: t.id,
    name: t.name,
    scopes: normalizeScopes(json<string[]>(t.scopes, [])),
    userId: t.user_id,
    lastUsedAt: t.last_used_at,
    expiresAt: t.expires_at,
    createdAt: t.created_at,
    ...(secret ? { token: secret } : {}),
  };
}

export async function issueToken(
  ctx: Ctx,
  userId: string,
  name: string,
  scopes: ApiScope[],
  expiresInDays: number | null,
) {
  // The product code prefix makes leaked tokens easy to find with secret scanners.
  const secret = `${product.code}_${randomToken(32)}`;
  const row: ApiTokensTable = {
    id: ulid(),
    user_id: userId,
    name,
    token_hash: sha256(secret),
    scopes: JSON.stringify([...new Set(scopes)]),
    last_used_at: null,
    expires_at: expiresInDays ? isoIn(expiresInDays * DAY) : null,
    created_at: nowIso(),
  };
  await ctx.db.insertInto('api_tokens').values(row).execute();
  return toToken(row, secret);
}

async function tokensOf(ctx: Ctx, userId: string) {
  return (
    await ctx.db
      .selectFrom('api_tokens')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('created_at', 'desc')
      .execute()
  ).map((t) => toToken(t));
}

async function botRow(ctx: Ctx, id: string) {
  const bot = await ctx.db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', id)
    .where('role', '=', 'bot')
    .executeTakeFirst();
  if (!bot) throw notFound('Bot');
  return bot;
}

async function toBot(ctx: Ctx, b: UsersTable): Promise<Bot> {
  return {
    user: toUser(b),
    description: b.bot_description,
    ownerId: b.bot_owner_id,
    tokens: await tokensOf(ctx, b.id),
  };
}

export function tokenRoutes(app: FastifyInstance, ctx: Ctx) {
  // ----- Personal tokens -----
  route(app, ctx, {
    method: 'GET',
    url: '/tokens',
    summary: 'List your personal API tokens',
    tags: ['integrations'],
    scope: 'session',
    handler: ({ user }) => tokensOf(ctx, user.id),
  });

  route(app, ctx, {
    method: 'POST',
    url: '/tokens',
    summary: 'Create a personal API token. The token is in this response only.',
    tags: ['integrations'],
    scope: 'session',
    body: CreateTokenInput,
    handler: async ({ user, body, ip }) => {
      if (!canGrantScopes(actorOf(user), body.scopes, false))
        throw forbidden('Only admins can create tokens with the "admin" scope.');
      const t = await issueToken(ctx, user.id, body.name, body.scopes, body.expiresInDays);
      await audit(ctx, {
        actorId: user.id,
        action: 'token.created',
        targetType: 'token',
        targetId: t.id,
        ip,
        metadata: { scopes: t.scopes, name: t.name },
      });
      return t;
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/tokens/:id',
    summary: 'Revoke a token (yours, or any bot’s if you’re an admin)',
    tags: ['integrations'],
    scope: 'session',
    handler: async ({ user, params, ip }) => {
      const t = await ctx.db
        .selectFrom('api_tokens as t')
        .innerJoin('users as u', 'u.id', 't.user_id')
        .select(['t.id', 't.user_id', 'u.role'])
        .where('t.id', '=', params.id!)
        .executeTakeFirst();
      const admin = user.role === 'admin' || user.role === 'owner';
      if (!t || (t.user_id !== user.id && !(admin && t.role === 'bot'))) throw notFound('Token');
      await ctx.db.deleteFrom('api_tokens').where('id', '=', t.id).execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'token.revoked',
        targetType: 'token',
        targetId: t.id,
        ip,
        metadata: { userId: t.user_id },
      });
    },
  });

  // ----- Bots (admins) -----
  route(app, ctx, {
    method: 'GET',
    url: '/bots',
    summary: 'List bot accounts with their tokens',
    tags: ['integrations'],
    auth: 'admin',
    scope: 'session',
    handler: async () => {
      const rows = await ctx.db
        .selectFrom('users')
        .selectAll()
        .where('role', '=', 'bot')
        .orderBy('display_name')
        .execute();
      return Promise.all(rows.map((b) => toBot(ctx, b)));
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/bots',
    summary: 'Create a bot account. Add it to projects, then give it a token.',
    tags: ['integrations'],
    auth: 'admin',
    scope: 'session',
    body: CreateBotInput,
    handler: async ({ user, body, ip }) => {
      const id = ulid();
      const row: UsersTable = {
        id,
        // Not a mailbox: `.invalid` never resolves (RFC 2606), so nothing is ever sent.
        email: `bot-${id.toLowerCase()}@bots.invalid`,
        display_name: body.name,
        role: 'bot',
        avatar_file_id: null,
        timezone: 'UTC',
        password_hash: null,
        totp_secret: null,
        totp_enabled: 0,
        recovery_codes: null,
        preferences: '{}',
        bot_owner_id: user.id,
        bot_description: body.description,
        deactivated_at: null,
        last_seen_at: null,
        created_at: nowIso(),
      };
      await ctx.db.insertInto('users').values(row).execute();
      ctx.hub.broadcast('user.created', { user: toUser(row) });
      await audit(ctx, {
        actorId: user.id,
        action: 'bot.created',
        targetType: 'user',
        targetId: id,
        ip,
        metadata: { name: body.name },
      });
      return toBot(ctx, row);
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/bots/:id',
    summary: 'Rename, describe, deactivate or reactivate a bot',
    tags: ['integrations'],
    auth: 'admin',
    scope: 'session',
    body: UpdateBotInput,
    handler: async ({ user, params, body, ip }) => {
      const bot = await botRow(ctx, params.id!);
      await ctx.db
        .updateTable('users')
        .set({
          ...(body.name !== undefined ? { display_name: body.name } : {}),
          ...(body.description !== undefined ? { bot_description: body.description } : {}),
          ...(body.active !== undefined
            ? { deactivated_at: body.active ? null : (bot.deactivated_at ?? nowIso()) }
            : {}),
        })
        .where('id', '=', bot.id)
        .execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'bot.updated',
        targetType: 'user',
        targetId: bot.id,
        ip,
        metadata: body,
      });
      await publishUser(ctx, bot.id);
      return toBot(ctx, await botRow(ctx, bot.id));
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/bots/:id/tokens',
    summary:
      'Give a bot a token (never with the "admin" scope). The token is in this response only.',
    tags: ['integrations'],
    auth: 'admin',
    scope: 'session',
    body: CreateTokenInput,
    handler: async ({ user, params, body, ip }) => {
      const bot = await botRow(ctx, params.id!);
      if (!canGrantScopes(actorOf(user), body.scopes, true))
        throw forbidden('Bots can’t have the "admin" scope.');
      const t = await issueToken(ctx, bot.id, body.name, body.scopes, body.expiresInDays);
      await audit(ctx, {
        actorId: user.id,
        action: 'token.created',
        targetType: 'token',
        targetId: t.id,
        ip,
        metadata: { botId: bot.id, scopes: t.scopes, name: t.name },
      });
      return t;
    },
  });
}
