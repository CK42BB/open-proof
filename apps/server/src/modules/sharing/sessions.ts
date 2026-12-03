// SPDX-License-Identifier: AGPL-3.0-only
// Guest sessions (skill proof-external-review-security §2). A guest session is a separate
// cookie from the user session, scoped to the guest's invitations or to one share link.
// Sliding 30-day expiry, capped at 90 days. A revoked or expired share link ends the session
// on the next request, so revocation is immediate.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { product } from '@opensuite/brand';
import type { Ctx } from '../../context.js';
import type { ShareLinksTable } from '../../db/schema.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { ulid } from '../../lib/ids.js';
import type { GuestPrincipal } from '../../lib/principal.js';
import { DAY, isoIn, nowIso } from '../../lib/time.js';

const SLIDING = 30 * DAY;
const HARD = 90 * DAY;
/** How long an email verification counts for deciding (step-up after that). */
export const RECENT_VERIFICATION_MS = DAY;

/** `__Host-` needs Secure, so plain-HTTP installs (local trials, tests) use the bare name. */
export const guestCookieName = (ctx: Ctx) =>
  ctx.config.secureCookies ? `__Host-${product.guestCookie}` : product.guestCookie;

export const linkActive = (l: ShareLinksTable, now = nowIso()) =>
  !l.revoked_at && (!l.expires_at || l.expires_at > now);

export async function createGuestSession(
  ctx: Ctx,
  opts: { guestId: string | null; linkId: string | null; verified: boolean },
  req: FastifyRequest,
  reply: FastifyReply,
) {
  // One guest session per browser: a new link replaces the previous session.
  const old = req.cookies?.[guestCookieName(ctx)];
  if (old)
    await ctx.db.deleteFrom('guest_sessions').where('token_hash', '=', sha256(old)).execute();
  const token = randomToken();
  const now = nowIso();
  const id = ulid();
  await ctx.db
    .insertInto('guest_sessions')
    .values({
      id,
      guest_id: opts.guestId,
      share_link_id: opts.linkId,
      token_hash: sha256(token),
      ip: req.ip ?? '',
      user_agent: (req.headers['user-agent'] ?? '').slice(0, 300),
      verified_at: opts.verified ? now : null,
      created_at: now,
      last_seen_at: now,
      expires_at: isoIn(SLIDING),
      hard_expires_at: isoIn(HARD),
    })
    .execute();
  reply.setCookie(guestCookieName(ctx), token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.config.secureCookies,
    maxAge: HARD / 1000,
  });
  return id;
}

export function clearGuestCookie(ctx: Ctx, reply: FastifyReply) {
  reply.clearCookie(guestCookieName(ctx), {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.config.secureCookies,
  });
}

/** The guest behind this request's guest cookie, or null (no cookie, expired, revoked, erased). */
export async function resolveGuest(ctx: Ctx, req: FastifyRequest): Promise<GuestPrincipal | null> {
  const token = req.cookies?.[guestCookieName(ctx)];
  if (!token) return null;
  return loadGuestSession(ctx, { tokenHash: sha256(token) }, true);
}

/** Load a guest session by token hash or id; null when it's no longer valid. */
export async function loadGuestSession(
  ctx: Ctx,
  by: { tokenHash: string } | { id: string },
  touch = false,
): Promise<GuestPrincipal | null> {
  const session = await ctx.db
    .selectFrom('guest_sessions')
    .selectAll()
    .where('tokenHash' in by ? 'token_hash' : 'id', '=', 'tokenHash' in by ? by.tokenHash : by.id)
    .executeTakeFirst();
  const now = nowIso();
  if (!session || session.expires_at < now || session.hard_expires_at < now) return null;
  const guest = session.guest_id
    ? ((await ctx.db
        .selectFrom('guests')
        .selectAll()
        .where('id', '=', session.guest_id)
        .executeTakeFirst()) ?? null)
    : null;
  if (session.guest_id && (!guest || guest.erased_at)) return null;
  let link: ShareLinksTable | null = null;
  if (session.share_link_id) {
    link =
      (await ctx.db
        .selectFrom('share_links')
        .selectAll()
        .where('id', '=', session.share_link_id)
        .executeTakeFirst()) ?? null;
    if (!link || !linkActive(link, now)) return null;
  }
  if (touch && Date.parse(session.last_seen_at) < Date.now() - 10 * 60_000) {
    const expires = new Date(Math.min(Date.now() + SLIDING, Date.parse(session.hard_expires_at)));
    await ctx.db
      .updateTable('guest_sessions')
      .set({ last_seen_at: now, expires_at: expires.toISOString() })
      .where('id', '=', session.id)
      .execute();
  }
  return { type: 'guest', id: guest?.id ?? session.id, guest, session, link };
}

export const recentlyVerified = (p: GuestPrincipal) =>
  !!p.session.verified_at &&
  Date.parse(p.session.verified_at) > Date.now() - RECENT_VERIFICATION_MS;
