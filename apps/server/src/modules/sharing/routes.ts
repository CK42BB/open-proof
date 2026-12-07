// SPDX-License-Identifier: AGPL-3.0-only
// Guest sign-in, share links and the guest's own session (PRD S-1..S-4, ADR 0010).
// Guest-facing endpoints never reveal whether a proof or link exists beyond what the caller
// already holds, and every secret check is rate limited.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  canCreateShareLink,
  CreateShareLinkInput,
  IdentifyInput,
  OpenShareLinkInput,
  projectRoleOf,
  RedeemInput,
  RequestAccessInput,
  UpdateGuestMeInput,
  UpdateShareLinkInput,
  VerifyCodeInput,
  type GuestMe,
  type Proof,
  type ProofGrant,
  type ShareLink,
} from '@opensuite/proof-shared';
import { z } from 'zod';
import { noteActivity } from '../activity/service.js';
import type { Ctx } from '../../context.js';
import { hashPassword, sha256, verifyPassword } from '../../lib/crypto.js';
import { forbidden, HttpError, notFound, unauthorized } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import type { GuestPrincipal } from '../../lib/principal.js';
import { route } from '../../lib/route.js';
import { HOUR, nowIso } from '../../lib/time.js';
import { refreshGuestScopes } from '../../realtime/gateway.js';
import { audit } from '../admin/audit.js';
import { notifyPeople } from '../notifications/service.js';
import { guestProofIds, linkProofIds } from '../proofs/access.js';
import { toProofs } from '../proofs/service.js';
import { actorOf, projectFor } from '../projects/service.js';
import {
  checkEmailCode,
  linkGone,
  linkNeedsVerification,
  linkVisits,
  logLinkEvent,
  newShareToken,
  sendEmailCode,
  spendSignInLink,
  toShareLink,
  upsertGuest,
} from './service.js';
import {
  clearGuestCookie,
  createGuestSession,
  guestCookieName,
  linkActive,
  recentlyVerified,
  resolveGuest,
} from './sessions.js';

const ipKey = (req: FastifyRequest) => req.ip ?? 'unknown';

/** The guest on this request, or 401. */
function requireGuest(req: FastifyRequest): GuestPrincipal {
  if (!req.guest) throw unauthorized('Open the review link from your email to continue');
  return req.guest;
}

export async function guestMe(ctx: Ctx, g: GuestPrincipal): Promise<GuestMe> {
  return {
    id: g.id,
    email: g.guest?.email ?? null,
    name: g.guest?.name ?? '',
    identified: !!g.guest,
    verified: !!g.guest && !!g.session.verified_at,
    recentlyVerified: !!g.guest && recentlyVerified(g),
    coached: !!g.guest?.coached_at,
    proofIds: await guestProofIds(ctx, g),
    shareLink: g.link
      ? {
          id: g.link.id,
          canComment: !!g.link.can_comment,
          canDownload: !!g.link.can_download,
          canDecide: !!g.link.can_decide,
          requireVerifiedEmail: linkNeedsVerification(g.link),
        }
      : null,
  };
}

const inactiveLink = () =>
  new HttpError(
    404,
    'link_inactive',
    'This link is no longer active. Ask the sender for a new one.',
  );

export function sharingRoutes(app: FastifyInstance, ctx: Ctx) {
  // ----- Guest sign-in -----

  route(app, ctx, {
    method: 'POST',
    url: '/guest/redeem',
    summary: 'Sign in as a guest with the code from a review link (single use)',
    tags: ['guests'],
    auth: 'none',
    body: RedeemInput,
    rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: ipKey },
    handler: async ({ body, req, reply, ip }) => {
      const r = await spendSignInLink(ctx, body.code);
      if (!r.spent) {
        // Reloading the page after a successful sign-in shouldn't fail.
        const current = await resolveGuest(ctx, req);
        if (current?.guest?.id !== r.row.guest_id) throw linkGone();
        return { proofId: r.row.proof_id };
      }
      await createGuestSession(
        ctx,
        { guestId: r.guest.id, linkId: null, verified: r.row.delivery === 'email' },
        req,
        reply,
      );
      await audit(ctx, {
        actorId: null,
        action: 'guest.sign_in',
        targetType: 'guest',
        targetId: r.guest.id,
        metadata: { proofId: r.row.proof_id, delivery: r.row.delivery },
        ip,
      });
      return { proofId: r.row.proof_id };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/share/open',
    summary: 'Open a share link (with its password, if it has one) and start a guest session',
    tags: ['guests'],
    auth: 'none',
    body: OpenShareLinkInput,
    rateLimit: {
      max: 10,
      timeWindow: '15 minutes',
      keyGenerator: (req) =>
        `${ipKey(req)}:${sha256(String((req.body as { token?: string })?.token ?? ''))}`,
    },
    handler: async ({ body, req, reply, ip }) => {
      const link = await ctx.db
        .selectFrom('share_links')
        .selectAll()
        .where('token_hash', '=', sha256(body.token))
        .executeTakeFirst();
      if (!link || !linkActive(link)) throw inactiveLink();
      if (link.password_hash) {
        if (!body.password)
          throw new HttpError(401, 'password_required', 'Enter the password for this link');
        if (!(await verifyPassword(body.password, link.password_hash)))
          throw new HttpError(401, 'wrong_password', 'That password isn’t right');
      }
      const current = await resolveGuest(ctx, req);
      if (current?.link?.id !== link.id) {
        await createGuestSession(
          ctx,
          { guestId: null, linkId: link.id, verified: false },
          req,
          reply,
        );
        await logLinkEvent(ctx, link.id, 'open', { ip });
      }
      return { proofIds: await linkProofIds(ctx, link) };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/guest/me',
    summary: 'The current guest session: who, what they may do, and which proofs they can open',
    tags: ['guests'],
    auth: 'none',
    handler: async ({ req }): Promise<GuestMe> => guestMe(ctx, requireGuest(req)),
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/guest/me',
    summary: 'Change your name, or mark the first-visit tips as seen',
    tags: ['guests'],
    auth: 'none',
    body: UpdateGuestMeInput,
    handler: async ({ req, body }): Promise<GuestMe> => {
      const g = requireGuest(req);
      if (!g.guest) throw forbidden('Tell us who you are first');
      const patch: Record<string, string> = {};
      if (body.name) patch.name = body.name;
      if (body.coached && !g.guest.coached_at) patch.coached_at = nowIso();
      if (Object.keys(patch).length)
        await ctx.db.updateTable('guests').set(patch).where('id', '=', g.guest.id).execute();
      return guestMe(ctx, (await resolveGuest(ctx, req))!);
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/guest/proofs',
    summary: 'Proofs this guest session can open',
    tags: ['guests'],
    auth: 'none',
    handler: async ({ req }): Promise<{ items: Proof[] }> => {
      const g = requireGuest(req);
      const ids = await guestProofIds(ctx, g);
      if (!ids.length) return { items: [] };
      const rows = await ctx.db
        .selectFrom('proofs')
        .innerJoin('projects', 'projects.id', 'proofs.project_id')
        .selectAll('proofs')
        .where('proofs.id', 'in', ids)
        .where('projects.status', '=', 'active')
        .orderBy('proofs.updated_at', 'desc')
        .execute();
      return { items: await toProofs(ctx, rows, false) };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/guest/identify',
    summary: 'Share-link visitors: give your name and email; we send a 6-digit code to confirm it',
    tags: ['guests'],
    auth: 'none',
    body: IdentifyInput,
    rateLimit: { max: 30, timeWindow: '1 hour', keyGenerator: ipKey },
    handler: async ({ req, body }) => {
      const g = requireGuest(req);
      if (!g.link) throw forbidden('Use the link from your invitation email');
      await perEmailLimit(body.email);
      await sendEmailCode(ctx, {
        sessionId: g.session.id,
        email: body.email,
        name: body.name,
        purpose: 'identify',
      });
      return { sent: true };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/guest/verify/send',
    summary: 'Send a fresh 6-digit code to confirm it’s still you (needed to decide)',
    tags: ['guests'],
    auth: 'none',
    rateLimit: { max: 30, timeWindow: '1 hour', keyGenerator: ipKey },
    handler: async ({ req }) => {
      const g = requireGuest(req);
      if (!g.guest) throw forbidden('Tell us who you are first');
      await perEmailLimit(g.guest.email);
      await sendEmailCode(ctx, {
        sessionId: g.session.id,
        email: g.guest.email,
        name: g.guest.name,
        purpose: 'step_up',
      });
      return { sent: true };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/guest/verify',
    summary: 'Confirm your email with the 6-digit code',
    tags: ['guests'],
    auth: 'none',
    body: VerifyCodeInput,
    rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: ipKey },
    handler: async ({ req, body, ip }): Promise<GuestMe> => {
      const g = requireGuest(req);
      const { email, name } = await checkEmailCode(ctx, g.session.id, body.code);
      const guest = g.guest ?? (await upsertGuest(ctx, email, name));
      if (guest.email !== email) throw forbidden();
      const now = nowIso();
      await ctx.db
        .updateTable('guest_sessions')
        .set({ guest_id: guest.id, verified_at: now })
        .where('id', '=', g.session.id)
        .execute();
      if (!guest.email_verified_at)
        await ctx.db
          .updateTable('guests')
          .set({ email_verified_at: now })
          .where('id', '=', guest.id)
          .execute();
      if (g.link && !g.guest)
        await logLinkEvent(ctx, g.link.id, 'identify', { guestId: guest.id, ip });
      if (g.link) await refreshGuestScopes(ctx, { linkId: g.link.id });
      return guestMe(ctx, (await resolveGuest(ctx, req))!);
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/guest/session',
    summary: 'Sign out of this guest session ("Not you?")',
    tags: ['guests'],
    auth: 'none',
    handler: async ({ req, reply }) => {
      const token = req.cookies?.[guestCookieName(ctx)];
      if (token) {
        const s = await ctx.db
          .selectFrom('guest_sessions')
          .select('id')
          .where('token_hash', '=', sha256(token))
          .executeTakeFirst();
        if (s) {
          await ctx.db.deleteFrom('guest_sessions').where('id', '=', s.id).execute();
          ctx.hub.kick({ guestSessionId: s.id });
        }
      }
      clearGuestCookie(ctx, reply);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/guest/request-access',
    summary: 'Ask for your own invitation to a proof (the proof owner is notified)',
    tags: ['guests'],
    auth: 'none',
    body: RequestAccessInput,
    rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: ipKey },
    handler: async ({ body }) => {
      const proof = await ctx.db
        .selectFrom('proofs')
        .select(['id', 'owner_id', 'name'])
        .where('id', '=', body.proofId)
        .executeTakeFirst();
      // Same answer whether or not the proof exists.
      if (proof)
        await notifyPeople(ctx, [{ type: 'user', id: proof.owner_id }], {
          kind: 'access_requested',
          proofId: proof.id,
          threadId: null,
          actor: null,
          title: `${body.name} asked to review ${proof.name}`,
          text: body.note
            ? `${body.email}: ${body.note}`
            : `${body.email} asked for an invitation.`,
          url: `/proofs/${proof.id}?panel=review`,
          urgent: true,
        });
      return { requested: true };
    },
  });

  async function perEmailLimit(email: string) {
    const since = new Date(Date.now() - HOUR).toISOString();
    const r = await ctx.db
      .selectFrom('email_codes')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('email', '=', email.toLowerCase())
      .where('created_at', '>', since)
      .executeTakeFirst();
    if (Number(r?.n ?? 0) >= 5)
      throw new HttpError(
        429,
        'rate_limited',
        'Too many codes for this email. Wait an hour and try again.',
      );
  }

  // ----- Share links (internal) -----

  /** The caller's grant on a share-link target, for canCreateShareLink. */
  async function targetGrant(
    user: Parameters<typeof actorOf>[0],
    targetType: 'proof' | 'folder',
    targetId: string,
  ): Promise<{ projectId: string; grant: ProofGrant }> {
    let projectId: string;
    let isProofOwner = false;
    if (targetType === 'proof') {
      const p = await ctx.db
        .selectFrom('proofs')
        .select(['project_id', 'owner_id'])
        .where('id', '=', targetId)
        .executeTakeFirst();
      if (!p) throw notFound('Proof');
      projectId = p.project_id;
      isProofOwner = p.owner_id === user.id;
    } else {
      const f = await ctx.db
        .selectFrom('folders')
        .select('project_id')
        .where('id', '=', targetId)
        .executeTakeFirst();
      if (!f) throw notFound('Folder');
      projectId = f.project_id;
    }
    const pc = await projectFor(ctx, user, projectId).catch(() => {
      throw notFound(targetType === 'proof' ? 'Proof' : 'Folder');
    });
    return {
      projectId,
      grant: {
        principal: 'user',
        projectRole: projectRoleOf(actorOf(user), pc.access),
        participantRole: null,
        isProofOwner,
        archived: pc.access.archived,
        locked: false,
        link: null,
        identified: true,
        verified: true,
        recentlyVerified: true,
        guestDownload: false,
      },
    };
  }

  const canManageLink = (grant: ProofGrant, l: { can_download: number; can_decide: number }) =>
    canCreateShareLink(grant, { canDownload: !!l.can_download, canDecide: !!l.can_decide });

  route(app, ctx, {
    method: 'GET',
    url: '/share-links',
    summary: 'Share links for a proof or a folder',
    tags: ['sharing'],
    query: z.object({ targetType: z.enum(['proof', 'folder']), targetId: z.string().max(64) }),
    handler: async ({ query, user }): Promise<{ items: ShareLink[] }> => {
      const { grant } = await targetGrant(user, query.targetType, query.targetId);
      const rows = await ctx.db
        .selectFrom('share_links')
        .selectAll()
        .where('target_type', '=', query.targetType)
        .where('target_id', '=', query.targetId)
        .orderBy('id', 'desc')
        .execute();
      const visits = await linkVisits(
        ctx,
        rows.map((r) => r.id),
      );
      return {
        items: rows.map((r) => toShareLink(ctx, r, visits.get(r.id) ?? 0, canManageLink(grant, r))),
      };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/share-links',
    summary: 'Create a share link for a proof or a folder',
    tags: ['sharing'],
    body: CreateShareLinkInput,
    rateLimit: { max: 60, timeWindow: '1 hour' },
    handler: async ({ body, user, ip }): Promise<ShareLink> => {
      const { projectId, grant } = await targetGrant(user, body.targetType, body.targetId);
      if (!canCreateShareLink(grant, body))
        throw forbidden('Only project managers can create links that allow downloads or decisions');
      const t = newShareToken(ctx);
      const row = {
        id: ulid(),
        project_id: projectId,
        target_type: body.targetType,
        target_id: body.targetId,
        token_hash: t.hash,
        token_enc: t.enc,
        label: body.label,
        can_comment: body.canComment ? 1 : 0,
        can_download: body.canDownload ? 1 : 0,
        can_decide: body.canDecide ? 1 : 0,
        password_hash: body.password ? await hashPassword(body.password) : null,
        require_verified_email: body.requireVerifiedEmail ? 1 : 0,
        expires_at: body.expiresAt,
        created_by: user.id,
        revoked_at: null,
        created_at: nowIso(),
      };
      await ctx.db.insertInto('share_links').values(row).execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'share_link.create',
        targetType: body.targetType,
        targetId: body.targetId,
        metadata: { linkId: row.id, canDownload: body.canDownload, canDecide: body.canDecide },
        ip,
      });
      if (body.targetType === 'proof')
        await noteActivity(ctx, {
          projectId,
          proofId: body.targetId,
          actor: { type: 'user', id: user.id },
          type: 'share.created',
          data: {
            label: body.label,
            canComment: body.canComment,
            canDownload: body.canDownload,
            canDecide: body.canDecide,
          },
        });
      return toShareLink(ctx, row, 0, true);
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/share-links/:id',
    summary: 'Rename, change the expiry of, or revoke a share link (revoking is immediate)',
    tags: ['sharing'],
    body: UpdateShareLinkInput,
    handler: async ({ params, body, user, ip }): Promise<ShareLink> => {
      const link = await ctx.db
        .selectFrom('share_links')
        .selectAll()
        .where('id', '=', params.id!)
        .executeTakeFirst();
      if (!link) throw notFound('Share link');
      const { grant } = await targetGrant(
        user,
        link.target_type as 'proof' | 'folder',
        link.target_id,
      );
      if (!canManageLink(grant, link)) throw forbidden();
      const patch: Record<string, string | null> = {};
      if (body.label !== undefined) patch.label = body.label;
      if (body.expiresAt !== undefined) patch.expires_at = body.expiresAt;
      if (body.revoked && !link.revoked_at) patch.revoked_at = nowIso();
      if (Object.keys(patch).length)
        await ctx.db.updateTable('share_links').set(patch).where('id', '=', link.id).execute();
      if (patch.revoked_at) {
        await audit(ctx, {
          actorId: user.id,
          action: 'share_link.revoke',
          targetType: link.target_type,
          targetId: link.target_id,
          metadata: { linkId: link.id },
          ip,
        });
        if (link.target_type === 'proof')
          await noteActivity(ctx, {
            projectId: link.project_id,
            proofId: link.target_id,
            actor: { type: 'user', id: user.id },
            type: 'share.revoked',
            data: { label: link.label },
          });
        await refreshGuestScopes(ctx, { linkId: link.id });
      }
      const row = await ctx.db
        .selectFrom('share_links')
        .selectAll()
        .where('id', '=', link.id)
        .executeTakeFirstOrThrow();
      const visits = await linkVisits(ctx, [row.id]);
      return toShareLink(ctx, row, visits.get(row.id) ?? 0, true);
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/share-links/:id/events',
    summary: 'Who used a share link, when, and what they did',
    tags: ['sharing'],
    handler: async ({ params, user }) => {
      const link = await ctx.db
        .selectFrom('share_links')
        .selectAll()
        .where('id', '=', params.id!)
        .executeTakeFirst();
      if (!link) throw notFound('Share link');
      const { grant } = await targetGrant(
        user,
        link.target_type as 'proof' | 'folder',
        link.target_id,
      );
      if (!canManageLink(grant, link)) throw notFound('Share link');
      const rows = await ctx.db
        .selectFrom('share_link_events as e')
        .leftJoin('guests as g', 'g.id', 'e.guest_id')
        .select(['e.id', 'e.action', 'e.proof_id', 'e.ip', 'e.created_at', 'g.name', 'g.email'])
        .where('e.share_link_id', '=', link.id)
        .orderBy('e.id', 'desc')
        .limit(500)
        .execute();
      return {
        items: rows.map((r) => ({
          id: r.id,
          action: r.action,
          proofId: r.proof_id,
          ip: r.ip,
          name: r.name,
          email: r.email,
          createdAt: r.created_at,
        })),
      };
    },
  });
}
