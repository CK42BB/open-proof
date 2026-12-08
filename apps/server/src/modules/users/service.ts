// SPDX-License-Identifier: AGPL-3.0-only
// Users: the only module that writes the users table. Others call these functions.
// Adapted from Chat apps/server/src/modules/users/service.ts @ 6faa2f5.
import {
  DEFAULT_PREFERENCES,
  type Me,
  type Role,
  type User,
  type UserPreferences,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { bool, json } from '../../db/index.js';
import type { UsersTable } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';

export function toUser(row: UsersTable): User {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role as Role,
    avatarUrl: null,
    timezone: row.timezone,
    deactivated: !!row.deactivated_at,
    isBot: row.role === 'bot',
    createdAt: row.created_at,
  };
}

export function preferencesOf(row: UsersTable): UserPreferences {
  return { ...DEFAULT_PREFERENCES, ...json<Partial<UserPreferences>>(row.preferences, {}) };
}

export function toMe(row: UsersTable): Me {
  return {
    ...toUser(row),
    totpEnabled: bool(row.totp_enabled),
    hasPassword: !!row.password_hash,
    preferences: preferencesOf(row),
  };
}

export async function getUserRow(ctx: Ctx, id: string) {
  const row = await ctx.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) throw notFound('User');
  return row;
}

export async function findUserByEmail(ctx: Ctx, email: string) {
  return ctx.db
    .selectFrom('users')
    .selectAll()
    .where('email', '=', email.trim().toLowerCase())
    .executeTakeFirst();
}

export async function userCount(ctx: Ctx) {
  const r = await ctx.db
    .selectFrom('users')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .executeTakeFirst();
  return Number(r?.n ?? 0);
}

export async function insertUser(
  ctx: Ctx,
  u: {
    email: string;
    displayName: string;
    role: Role;
    passwordHash: string | null;
    timezone?: string;
  },
): Promise<UsersTable> {
  const row: UsersTable = {
    id: ulid(),
    email: u.email.trim().toLowerCase(),
    display_name: u.displayName,
    role: u.role,
    avatar_file_id: null,
    timezone: u.timezone ?? 'UTC',
    password_hash: u.passwordHash,
    totp_secret: null,
    totp_enabled: 0,
    recovery_codes: null,
    preferences: '{}',
    bot_owner_id: null,
    bot_description: '',
    deactivated_at: null,
    last_seen_at: null,
    created_at: nowIso(),
  };
  await ctx.db.insertInto('users').values(row).execute();
  ctx.hub.broadcast('user.created', { user: toUser(row) });
  return row;
}

/** Re-read a user after a change and tell connected clients. */
export async function publishUser(ctx: Ctx, id: string) {
  const row = await getUserRow(ctx, id);
  ctx.hub.broadcast('user.updated', { user: toUser(row) });
  return row;
}
