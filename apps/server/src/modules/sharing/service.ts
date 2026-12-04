// SPDX-License-Identifier: AGPL-3.0-only
// External reviewers (PRD §6.9, ADR 0010, skill proof-external-review-security).
//  - Guests are identified by a verified email. Sign-in links are single-use, stored hashed,
//    and travel in the URL fragment (/r/<proofId>#k=<code>) so they never reach server logs.
//  - A link we emailed proves the email; a link copied by staff ("manual") doesn't, so its
//    session can view and comment but must verify a 6-digit code before deciding.
//  - Share links are stored hashed (plus encrypted for re-copying) and re-checked on every
//    request through the guest session.
import type { ShareLink } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type { GuestsTable, ShareLinksTable } from '../../db/schema.js';
import {
  decryptAtRest,
  encryptAtRest,
  randomToken,
  sha256,
  sixDigitCode,
} from '../../lib/crypto.js';
import { HttpError } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { DAY, isoIn, nowIso } from '../../lib/time.js';
import { emailConfigured, sendMail, signature } from '../notifications/email.js';

export const SIGN_IN_TTL = 7 * DAY;
export const CODE_TTL = 15 * 60_000;
const MAX_CODE_ATTEMPTS = 5;

export const reviewUrl = (ctx: Ctx, proofId: string, code?: string) =>
  `${ctx.config.publicUrl}/r/${proofId}${code ? `#k=${code}` : ''}`;
export const shareUrl = (ctx: Ctx, token: string) => `${ctx.config.publicUrl}/s/${token}`;

/** Find or create the guest for an email (names are updated only if none was known). */
export async function upsertGuest(ctx: Ctx, email: string, name?: string): Promise<GuestsTable> {
  const e = email.trim().toLowerCase();
  const existing = await ctx.db
    .selectFrom('guests')
    .selectAll()
    .where('email', '=', e)
    .executeTakeFirst();
  if (existing) return existing;
  const row: GuestsTable = {
    id: ulid(),
    email: e,
    name: name?.trim() || e.split('@')[0]!,
    email_verified_at: null,
    coached_at: null,
    erased_at: null,
    created_at: nowIso(),
  };
  try {
    await ctx.db.insertInto('guests').values(row).execute();
    return row;
  } catch {
    // Lost a race with another insert for the same email.
    return ctx.db.selectFrom('guests').selectAll().where('email', '=', e).executeTakeFirstOrThrow();
  }
}

export async function createSignInLink(
  ctx: Ctx,
  o: { guestId: string; proofId: string; delivery: 'email' | 'manual'; createdBy: string | null },
) {
  const code = randomToken(32);
  await ctx.db
    .insertInto('sign_in_links')
    .values({
      id: ulid(),
      guest_id: o.guestId,
      proof_id: o.proofId,
      code_hash: sha256(code),
      delivery: o.delivery,
      expires_at: isoIn(SIGN_IN_TTL),
      used_at: null,
      created_by: o.createdBy,
      created_at: nowIso(),
    })
    .execute();
  return { code, url: reviewUrl(ctx, o.proofId, code) };
}

const linkGone = () =>
  new HttpError(
    410,
    'link_expired',
    'This review link has expired or was already used. Ask the sender for a new one, or request access below.',
  );

/**
 * Spend a sign-in link. Single use: the UPDATE only succeeds while used_at is null.
 * Returns what's needed to start the session.
 */
export async function spendSignInLink(ctx: Ctx, code: string) {
  const row = await ctx.db
    .selectFrom('sign_in_links')
    .selectAll()
    .where('code_hash', '=', sha256(code))
    .executeTakeFirst();
  if (!row || row.expires_at < nowIso()) throw linkGone();
  const r = await ctx.db
    .updateTable('sign_in_links')
    .set({ used_at: nowIso() })
    .where('id', '=', row.id)
    .where('used_at', 'is', null)
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) return { row, spent: false as const };
  const guest = await ctx.db
    .selectFrom('guests')
    .selectAll()
    .where('id', '=', row.guest_id)
    .executeTakeFirst();
  if (!guest || guest.erased_at) throw linkGone();
  if (row.delivery === 'email' && !guest.email_verified_at)
    await ctx.db
      .updateTable('guests')
      .set({ email_verified_at: nowIso() })
      .where('id', '=', guest.id)
      .execute();
  return { row, guest, spent: true as const };
}

export { linkGone };

// ----- Email codes (share-link identity and step-up) -----

export async function sendEmailCode(
  ctx: Ctx,
  o: { sessionId: string; email: string; name: string; purpose: 'identify' | 'step_up' },
) {
  if (!emailConfigured(ctx))
    throw new HttpError(
      503,
      'email_not_configured',
      'This server can’t send email, so we can’t check your address. Ask the person who shared this to record your decision.',
    );
  // One live code per session: older ones stop working.
  await ctx.db
    .updateTable('email_codes')
    .set({ used_at: nowIso() })
    .where('session_id', '=', o.sessionId)
    .where('used_at', 'is', null)
    .execute();
  const code = sixDigitCode();
  await ctx.db
    .insertInto('email_codes')
    .values({
      id: ulid(),
      session_id: o.sessionId,
      email: o.email,
      name: o.name,
      code_hash: sha256(`${o.sessionId}:${code}`),
      attempts: 0,
      expires_at: isoIn(CODE_TTL),
      used_at: null,
      created_at: nowIso(),
    })
    .execute();
  await sendMail(ctx, {
    to: o.email,
    subject: `Your code: ${code}`,
    lines: [
      `Your code is ${code}. It works for 15 minutes.`,
      o.purpose === 'identify'
        ? 'Enter it on the review page to confirm this is your email address.'
        : 'Enter it on the review page to confirm it’s still you before you record a decision.',
      'If you didn’t ask for this, you can ignore this email.',
    ],
    footer: signature(ctx),
  });
}

/** Check a code for a session. Returns the email and name it was sent for. */
export async function checkEmailCode(ctx: Ctx, sessionId: string, code: string) {
  const row = await ctx.db
    .selectFrom('email_codes')
    .selectAll()
    .where('session_id', '=', sessionId)
    .where('used_at', 'is', null)
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const wrong = () =>
    new HttpError(
      400,
      'invalid_code',
      'That code isn’t right. Check the latest email and try again.',
    );
  if (!row || row.expires_at < nowIso())
    throw new HttpError(
      400,
      'code_expired',
      'That code has expired. Send a new one and use the latest email.',
    );
  if (row.attempts >= MAX_CODE_ATTEMPTS) throw wrong();
  if (row.code_hash !== sha256(`${sessionId}:${code}`)) {
    await ctx.db
      .updateTable('email_codes')
      .set({ attempts: row.attempts + 1 })
      .where('id', '=', row.id)
      .execute();
    throw wrong();
  }
  const r = await ctx.db
    .updateTable('email_codes')
    .set({ used_at: nowIso() })
    .where('id', '=', row.id)
    .where('used_at', 'is', null)
    .executeTakeFirst();
  if (Number(r.numUpdatedRows) !== 1) throw wrong();
  return { email: row.email, name: row.name };
}

// ----- Share links -----

export function toShareLink(
  ctx: Ctx,
  r: ShareLinksTable,
  visits: number,
  canSeeUrl: boolean,
): ShareLink {
  const token = canSeeUrl ? decryptAtRest(ctx.config.secret, r.token_enc) : null;
  return {
    id: r.id,
    targetType: r.target_type as ShareLink['targetType'],
    targetId: r.target_id,
    projectId: r.project_id,
    label: r.label,
    canComment: !!r.can_comment,
    canDownload: !!r.can_download,
    canDecide: !!r.can_decide,
    hasPassword: !!r.password_hash,
    requireVerifiedEmail: !!r.require_verified_email,
    expiresAt: r.expires_at,
    createdBy: r.created_by,
    revokedAt: r.revoked_at,
    createdAt: r.created_at,
    url: token ? shareUrl(ctx, token) : null,
    visits,
  };
}

export function newShareToken(ctx: Ctx) {
  const token = randomToken(24);
  return { token, hash: sha256(token), enc: encryptAtRest(ctx.config.secret, token) };
}

/** Visits per link, for the manage view. */
export async function linkVisits(ctx: Ctx, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  const rows = await ctx.db
    .selectFrom('share_link_events')
    .select(['share_link_id', (eb) => eb.fn.countAll<number>().as('n')])
    .where('share_link_id', 'in', ids)
    .where('action', '=', 'open')
    .groupBy('share_link_id')
    .execute();
  return new Map(rows.map((r) => [r.share_link_id, Number(r.n)]));
}

export async function logLinkEvent(
  ctx: Ctx,
  linkId: string,
  action: 'open' | 'identify' | 'comment' | 'decide' | 'download',
  o: { guestId?: string | null; proofId?: string | null; ip?: string | null } = {},
) {
  await ctx.db
    .insertInto('share_link_events')
    .values({
      id: ulid(),
      share_link_id: linkId,
      guest_id: o.guestId ?? null,
      action,
      proof_id: o.proofId ?? null,
      ip: o.ip ?? null,
      created_at: nowIso(),
    })
    .execute();
}

/** Does this link need a verified email before the visitor can comment or decide? */
export const linkNeedsVerification = (l: ShareLinksTable) =>
  !!l.can_comment || !!l.can_decide || !!l.require_verified_email;
