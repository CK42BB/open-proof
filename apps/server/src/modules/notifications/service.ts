// SPDX-License-Identifier: AGPL-3.0-only
// Notifications (PRD §6.10): in-app for internal people, email for everyone (guests get email
// only), Web Push for internal people who aren't looking at the app. Review requests, mentions
// and access requests are sent at once; everything else waits for the digest. Quiet hours hold
// back push and email.
// Adapted from Chat apps/server/src/modules/notifications/service.ts @ 7a59d48.
import type { Notification, NotificationKind, PrincipalType } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type { NotificationsTable, UsersTable } from '../../db/schema.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import { preferencesOf } from '../users/service.js';
import { createSignInLink } from '../sharing/service.js';
import { emailConfigured, sendMail, signature } from './email.js';

export interface PrincipalRef {
  type: PrincipalType;
  id: string;
}

export interface NewNotification {
  kind: NotificationKind;
  proofId: string | null;
  threadId: string | null;
  actor: PrincipalRef | null;
  title: string;
  text: string;
  /** App path, e.g. /p/<proofId>?thread=<id>. Guests get a fresh sign-in link instead. */
  url: string;
  urgent: boolean;
}

export function toNotification(n: NotificationsTable, actorName: string | null): Notification {
  return {
    id: n.id,
    kind: n.kind as NotificationKind,
    proofId: n.proof_id,
    threadId: n.thread_id,
    actor:
      n.actor_type && n.actor_id
        ? { type: n.actor_type as PrincipalType, id: n.actor_id, name: actorName ?? '' }
        : null,
    title: n.title,
    text: n.text,
    url: n.url,
    read: !!n.read_at,
    createdAt: n.created_at,
  };
}

/** Actor names for a batch of notifications (users and guests). */
export async function actorNames(ctx: Ctx, rows: NotificationsTable[]) {
  const users = [...new Set(rows.filter((r) => r.actor_type === 'user').map((r) => r.actor_id!))];
  const guests = [...new Set(rows.filter((r) => r.actor_type === 'guest').map((r) => r.actor_id!))];
  const out = new Map<string, string>();
  if (users.length)
    for (const u of await ctx.db
      .selectFrom('users')
      .select(['id', 'display_name'])
      .where('id', 'in', users)
      .execute())
      out.set(`user:${u.id}`, u.display_name);
  if (guests.length)
    for (const g of await ctx.db
      .selectFrom('guests')
      .select(['id', 'name'])
      .where('id', 'in', guests)
      .execute())
      out.set(`guest:${g.id}`, g.name);
  return out;
}

/** Inside the user's quiet hours (in their timezone)? */
export function isQuiet(user: UsersTable, now = new Date()) {
  const q = preferencesOf(user).quietHours;
  if (!q.enabled) return false;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: user.timezone || 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const hm = `${get('hour')}:${get('minute')}`.replace(/^24/, '00');
    return q.start <= q.end ? hm >= q.start && hm < q.end : hm >= q.start || hm < q.end;
  } catch {
    return false;
  }
}

let webpush: typeof import('web-push') | null = null;
async function getWebPush(ctx: Ctx) {
  if (!webpush) {
    webpush = await import('web-push');
    webpush.setVapidDetails(
      ctx.config.vapid.subject,
      ctx.config.vapid.publicKey,
      ctx.config.vapid.privateKey,
    );
  }
  return webpush;
}

export async function sendPush(ctx: Ctx, userId: string, payload: Record<string, unknown>) {
  if (!ctx.config.webPush) return;
  const subs = await ctx.db
    .selectFrom('push_subscriptions')
    .selectAll()
    .where('user_id', '=', userId)
    .execute();
  if (!subs.length) return;
  const wp = await getWebPush(ctx);
  await Promise.all(
    subs.map(async (s) => {
      try {
        await wp.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          { TTL: 3600 },
        );
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410)
          await ctx.db.deleteFrom('push_subscriptions').where('id', '=', s.id).execute();
        else ctx.log.debug({ err }, 'web push failed');
      }
    }),
  );
}

/**
 * Record and deliver a notification. The actor never notifies themselves; deactivated users,
 * bots and erased guests are skipped. Delivery (email, push) runs after the response.
 */
export async function notifyPeople(ctx: Ctx, recipients: PrincipalRef[], n: NewNotification) {
  const seen = new Set<string>();
  const list = recipients.filter((r) => {
    const k = `${r.type}:${r.id}`;
    if (seen.has(k) || (n.actor && n.actor.type === r.type && n.actor.id === r.id)) return false;
    seen.add(k);
    return true;
  });
  if (!list.length) return;
  const userIds = list.filter((r) => r.type === 'user').map((r) => r.id);
  const guestIds = list.filter((r) => r.type === 'guest').map((r) => r.id);
  const users = userIds.length
    ? await ctx.db.selectFrom('users').selectAll().where('id', 'in', userIds).execute()
    : [];
  const guests = guestIds.length
    ? await ctx.db.selectFrom('guests').selectAll().where('id', 'in', guestIds).execute()
    : [];
  const now = nowIso();
  const rows: NotificationsTable[] = [];
  for (const u of users) {
    if (u.deactivated_at || u.role === 'bot') continue;
    rows.push(row(n, 'user', u.id, now));
  }
  for (const g of guests) {
    if (g.erased_at) continue;
    rows.push(row(n, 'guest', g.id, now));
  }
  if (!rows.length) return;
  await ctx.db.insertInto('notifications').values(rows).execute();
  const names = await actorNames(ctx, rows);
  for (const r of rows) {
    if (r.recipient_type !== 'user') continue;
    const dto = toNotification(
      r,
      n.actor ? (names.get(`${n.actor.type}:${n.actor.id}`) ?? null) : null,
    );
    ctx.hub.sendToUsers([r.recipient_id], 'notification', { notification: dto });
    const user = users.find((u) => u.id === r.recipient_id)!;
    if (!ctx.hub.isOnline(user.id) && !isQuiet(user))
      ctx.tasks.run('push', () =>
        sendPush(ctx, user.id, { title: n.title, body: n.text, url: n.url, tag: n.url }),
      );
  }
  if (n.urgent && emailConfigured(ctx)) ctx.tasks.run('email-now', () => emailNow(ctx, rows));
}

function row(n: NewNotification, type: string, id: string, now: string): NotificationsTable {
  return {
    id: ulid(),
    recipient_type: type,
    recipient_id: id,
    kind: n.kind,
    proof_id: n.proofId,
    thread_id: n.threadId,
    actor_type: n.actor?.type ?? null,
    actor_id: n.actor?.id ?? null,
    title: n.title,
    text: n.text,
    url: n.url,
    urgent: n.urgent ? 1 : 0,
    read_at: null,
    emailed_at: null,
    created_at: now,
  };
}

/** Where a notification email points: the app for users, a fresh sign-in link for guests. */
async function linkFor(ctx: Ctx, r: NotificationsTable) {
  if (r.recipient_type === 'guest' && r.proof_id) {
    return (
      await createSignInLink(ctx, {
        guestId: r.recipient_id,
        proofId: r.proof_id,
        delivery: 'email',
        createdBy: null,
      })
    ).url;
  }
  return `${ctx.config.publicUrl}${r.url}`;
}

async function recipientEmail(ctx: Ctx, r: NotificationsTable) {
  if (r.recipient_type === 'guest') {
    const g = await ctx.db
      .selectFrom('guests')
      .selectAll()
      .where('id', '=', r.recipient_id)
      .executeTakeFirst();
    return g && !g.erased_at ? { email: g.email, quiet: false, wants: true } : null;
  }
  const u = await ctx.db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', r.recipient_id)
    .executeTakeFirst();
  if (!u || u.deactivated_at) return null;
  return { email: u.email, quiet: isQuiet(u), wants: preferencesOf(u).emailNotifications };
}

const footerFor = (ctx: Ctx, type: string) =>
  type === 'guest'
    ? `${signature(ctx)} You get these because you were asked to review work.`
    : `${signature(ctx)} Change what we email you: ${ctx.config.publicUrl}/settings/notifications`;

async function emailNow(ctx: Ctx, rows: NotificationsTable[]) {
  for (const r of rows) {
    const who = await recipientEmail(ctx, r);
    if (!who || !who.wants || who.quiet) continue; // quiet hours: the digest picks it up later
    const url = await linkFor(ctx, r);
    await sendMail(ctx, {
      to: who.email,
      subject: r.title,
      lines: [r.text].filter(Boolean),
      action: { label: r.recipient_type === 'guest' ? 'Open the review' : 'Open', url },
      footer: footerFor(ctx, r.recipient_type),
    });
    await ctx.db
      .updateTable('notifications')
      .set({ emailed_at: nowIso() })
      .where('id', '=', r.id)
      .execute();
  }
}

/**
 * Digest: unread, un-emailed notifications older than each person's delay (guests: 15 min).
 * Runs from the scheduler; safe to run twice.
 */
export async function sendDigests(ctx: Ctx) {
  if (!emailConfigured(ctx)) return;
  const pending = await ctx.db
    .selectFrom('notifications')
    .select(['recipient_type', 'recipient_id'])
    .distinct()
    .where('read_at', 'is', null)
    .where('emailed_at', 'is', null)
    .execute();
  for (const p of pending) {
    let delayMin = 15;
    if (p.recipient_type === 'user') {
      const u = await ctx.db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', p.recipient_id)
        .executeTakeFirst();
      if (!u) continue;
      const prefs = preferencesOf(u);
      if (!prefs.emailNotifications || isQuiet(u) || ctx.hub.isOnline(u.id)) continue;
      delayMin = prefs.emailDelayMinutes;
    }
    const cutoff = new Date(Date.now() - delayMin * 60_000).toISOString();
    const items = await ctx.db
      .selectFrom('notifications')
      .selectAll()
      .where('recipient_type', '=', p.recipient_type)
      .where('recipient_id', '=', p.recipient_id)
      .where('read_at', 'is', null)
      .where('emailed_at', 'is', null)
      .where('created_at', '<=', cutoff)
      .orderBy('id')
      .limit(50)
      .execute();
    if (!items.length) continue;
    const who = await recipientEmail(ctx, items[0]!);
    if (!who) continue;
    const lines: string[] = [];
    for (const i of items)
      lines.push(`${i.title}${i.text ? ` — ${i.text}` : ''}\n${await linkFor(ctx, i)}`);
    try {
      await sendMail(ctx, {
        to: who.email,
        subject: `${items.length} update${items.length > 1 ? 's' : ''} on your reviews`,
        lines: ['Here’s what happened since we last wrote:', ...lines],
        footer: footerFor(ctx, p.recipient_type),
      });
      await ctx.db
        .updateTable('notifications')
        .set({ emailed_at: nowIso() })
        .where(
          'id',
          'in',
          items.map((i) => i.id),
        )
        .execute();
    } catch (err) {
      ctx.log.warn({ err }, 'failed to send digest email');
    }
  }
}
