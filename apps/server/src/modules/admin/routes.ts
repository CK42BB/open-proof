// SPDX-License-Identifier: AGPL-3.0-only
// Admin console API: people, invites, organization settings, audit log.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  canChangeRole,
  canDeactivate,
  canInvite,
  CreateInviteInput,
  UpdateOrgSettingsInput,
  UpdateUserInput,
  type Actor,
  type AuditEntry,
  type Invite,
  type Page,
  type Role,
  type User,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { InvitesTable, UsersTable } from '../../db/schema.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { Pagination, route } from '../../lib/route.js';
import { DAY, isoIn, nowIso } from '../../lib/time.js';
import { getUserRow, publishUser, toUser } from '../users/service.js';
import { audit } from './audit.js';

const actor = (u: UsersTable): Actor => ({
  id: u.id,
  role: u.role as Role,
  deactivated: !!u.deactivated_at,
});

function toInvite(row: InvitesTable): Invite {
  return {
    id: row.id,
    role: row.role as Role,
    email: row.email,
    maxUses: row.max_uses,
    uses: row.uses,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

export function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  // ----- People -----
  route(app, ctx, {
    method: 'GET',
    url: '/admin/users',
    summary: 'List every account, including deactivated ones',
    tags: ['admin'],
    auth: 'admin',
    handler: async (): Promise<User[]> => {
      const rows = await ctx.db.selectFrom('users').selectAll().orderBy('created_at').execute();
      return rows.map(toUser);
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/admin/users/:id',
    summary: 'Change a role, or deactivate / reactivate an account',
    tags: ['admin'],
    auth: 'admin',
    body: UpdateUserInput,
    handler: async ({ body, user, params, ip }): Promise<User> => {
      const target = await getUserRow(ctx, params.id!);
      const a = actor(user);
      if (body.role !== undefined && body.role !== target.role) {
        if (!canChangeRole(a, actor(target), body.role as Role))
          throw forbidden('You can’t change this person’s role.');
        if (target.role === 'owner') await assertAnotherOwner(ctx, target.id);
        await ctx.db
          .updateTable('users')
          .set({ role: body.role })
          .where('id', '=', target.id)
          .execute();
        await audit(ctx, {
          actorId: user.id,
          action: 'user.role_changed',
          targetType: 'user',
          targetId: target.id,
          ip,
          metadata: { from: target.role, to: body.role },
        });
      }
      if (body.deactivated !== undefined && body.deactivated !== !!target.deactivated_at) {
        if (!canDeactivate(a, actor(target))) throw forbidden('You can’t deactivate this account.');
        if (body.deactivated && target.role === 'owner') await assertAnotherOwner(ctx, target.id);
        await ctx.db
          .updateTable('users')
          .set({ deactivated_at: body.deactivated ? nowIso() : null })
          .where('id', '=', target.id)
          .execute();
        if (body.deactivated) {
          await ctx.db.deleteFrom('sessions').where('user_id', '=', target.id).execute();
          ctx.hub.kick({ userId: target.id });
        }
        await audit(ctx, {
          actorId: user.id,
          action: body.deactivated ? 'user.deactivated' : 'user.reactivated',
          targetType: 'user',
          targetId: target.id,
          ip,
        });
      }
      return toUser(await publishUser(ctx, target.id));
    },
  });

  // ----- Invites -----
  route(app, ctx, {
    method: 'GET',
    url: '/invites',
    summary: 'List open invites',
    tags: ['admin'],
    auth: 'admin',
    handler: async (): Promise<Invite[]> => {
      const rows = await ctx.db
        .selectFrom('invites')
        .selectAll()
        .where('revoked_at', 'is', null)
        .orderBy('created_at', 'desc')
        .execute();
      const now = nowIso();
      return rows
        .filter(
          (r) =>
            (!r.expires_at || r.expires_at > now) && (r.max_uses == null || r.uses < r.max_uses),
        )
        .map(toInvite);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/invites',
    summary: 'Create an invite; the code and link are returned only once',
    tags: ['admin'],
    auth: 'admin',
    body: CreateInviteInput,
    rateLimit: { max: 60, timeWindow: '1 hour' },
    handler: async ({ body, user, ip }): Promise<Invite> => {
      if (!canInvite(actor(user), body.role)) throw forbidden('You can’t invite that role.');
      if (
        body.email &&
        (await ctx.db
          .selectFrom('users')
          .select('id')
          .where('email', '=', body.email)
          .executeTakeFirst())
      )
        throw badRequest(`${body.email} already has an account.`);
      const code = randomToken(24);
      const row: InvitesTable = {
        id: ulid(),
        code_hash: sha256(code),
        created_by: user.id,
        role: body.role,
        email: body.email ?? null,
        max_uses: body.email ? 1 : (body.maxUses ?? null),
        uses: 0,
        expires_at: isoIn(body.expiresInDays * DAY),
        revoked_at: null,
        created_at: nowIso(),
      };
      await ctx.db.insertInto('invites').values(row).execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'invite.created',
        targetType: 'invite',
        targetId: row.id,
        ip,
        metadata: { role: row.role, email: row.email },
      });
      return { ...toInvite(row), code, url: `${ctx.config.publicUrl}/invite/${code}` };
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/invites/:id',
    summary: 'Revoke an invite',
    tags: ['admin'],
    auth: 'admin',
    handler: async ({ params, user, ip }) => {
      const r = await ctx.db
        .updateTable('invites')
        .set({ revoked_at: nowIso() })
        .where('id', '=', params.id!)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw notFound('Invite');
      await audit(ctx, {
        actorId: user.id,
        action: 'invite.revoked',
        targetType: 'invite',
        targetId: params.id!,
        ip,
      });
    },
  });

  // ----- Organization settings -----
  route(app, ctx, {
    method: 'GET',
    url: '/admin/settings',
    summary: 'Organization settings',
    tags: ['admin'],
    auth: 'admin',
    handler: async () => ctx.settings.public(),
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/admin/settings',
    summary: 'Update organization settings',
    tags: ['admin'],
    auth: 'admin',
    body: UpdateOrgSettingsInput,
    handler: async ({ body, user, ip }) => {
      if (body.ssoOnly && !ctx.config.oidc)
        throw badRequest(
          'Set up single sign-on (OIDC_ISSUER and OIDC_CLIENT_ID) before requiring it.',
        );
      if (body.maxUploadMb !== undefined && body.maxUploadMb > ctx.config.maxUploadMb)
        throw badRequest(
          `The server allows at most ${ctx.config.maxUploadMb} MB. Raise the server limit first.`,
        );
      if (body.defaultTemplateId) {
        const t = await ctx.db
          .selectFrom('workflow_templates')
          .select('project_id')
          .where('id', '=', body.defaultTemplateId)
          .executeTakeFirst();
        if (!t || t.project_id) throw badRequest('Choose a template saved for everyone');
      }
      await ctx.settings.update(body);
      await audit(ctx, {
        actorId: user.id,
        action: 'settings.updated',
        targetType: 'org',
        ip,
        metadata: { keys: Object.keys(body) },
      });
      ctx.hub.broadcast('settings.updated', {});
      return ctx.settings.public();
    },
  });

  // ----- Audit log -----
  route(app, ctx, {
    method: 'GET',
    url: '/admin/audit',
    summary: 'Audit log, newest first',
    tags: ['admin'],
    auth: 'admin',
    query: Pagination.extend({ action: z.string().max(64).optional() }),
    handler: async ({ query }): Promise<Page<AuditEntry>> => {
      let q = ctx.db
        .selectFrom('audit_log')
        .selectAll()
        .orderBy('id', 'desc')
        .limit(query.limit + 1);
      if (query.cursor) q = q.where('id', '<', query.cursor);
      if (query.action) q = q.where('action', '=', query.action);
      const rows = await q.execute();
      const more = rows.length > query.limit;
      const items = rows.slice(0, query.limit).map((r) => ({
        id: r.id,
        actorId: r.actor_id,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        metadata: json<Record<string, unknown>>(r.metadata, {}),
        ip: r.ip,
        createdAt: r.created_at,
      }));
      return { items, nextCursor: more ? (items.at(-1)?.id ?? null) : null };
    },
  });
}

/** An org always keeps at least one active owner. */
async function assertAnotherOwner(ctx: Ctx, exceptId: string) {
  const other = await ctx.db
    .selectFrom('users')
    .select('id')
    .where('role', '=', 'owner')
    .where('deactivated_at', 'is', null)
    .where('id', '!=', exceptId)
    .executeTakeFirst();
  if (!other) throw badRequest('Make someone else an owner first. Every organization needs one.');
}
