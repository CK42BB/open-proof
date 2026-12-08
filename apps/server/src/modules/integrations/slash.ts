// SPDX-License-Identifier: AGPL-3.0-only
// The `/proof` slash command for OpenChat (PRD I-6, SUITE-PLAN §6 "Chat ⇄ Proof").
//
// An org admin registers a custom slash command in Chat pointing at
// POST /api/v1/integrations/chat/command and pastes the signing secret Chat shows into this
// product. Chat signs each call (X-Suite-Timestamp, X-Suite-Signature over `${ts}.${body}`);
// we refuse unsigned, wrongly signed or stale (over 5 minutes) calls.
//
// Chat tells us only its own user id and name, so each person links their Chat account once
// through a signed link they open while signed in here. Nothing is ever approved from Chat:
// `/proof approve <proof>` answers with a link that opens the proof's decision panel, and the
// person confirms there (the decision record keeps its usual IP, version hash and session).
import type { FastifyInstance } from 'fastify';
import { product } from '@opensuite/brand';
import {
  ChatCommandPayload,
  ChatSettingsInput,
  LinkChatInput,
  type ChatIntegration,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { decryptAtRest, encryptAtRest, hmacSha256, safeEqual } from '../../lib/crypto.js';
import { badRequest, unauthorized } from '../../lib/errors.js';
import { userPrincipal } from '../../lib/principal.js';
import { route } from '../../lib/route.js';
import { HOUR, nowIso } from '../../lib/time.js';
import { audit } from '../admin/audit.js';
import { proofAccess } from '../proofs/access.js';
import { listMyReviews } from '../workflow/routes.js';

const SECRET_KEY = 'chat:slash-secret';
const MAX_SKEW_S = 5 * 60;
const LINK_TTL_MS = HOUR;
const INBOX_LINES = 10;

export const commandPath = '/api/v1/integrations/chat/command';

async function slashSecret(ctx: Ctx) {
  const row = await ctx.db
    .selectFrom('kv')
    .select('value')
    .where('key', '=', SECRET_KEY)
    .executeTakeFirst();
  return row ? decryptAtRest(ctx.config.secret, row.value) : null;
}

/** Verify Chat's signature. Chat prefixes `sha256=`; the suite scheme prefixes `v1=`. */
export function verifyChatSignature(
  secret: string,
  body: string,
  ts: string | undefined,
  sig: string | undefined,
  nowSec = Math.floor(Date.now() / 1000),
) {
  if (!ts || !sig || !/^\d{1,12}$/.test(ts)) return false;
  if (Math.abs(nowSec - Number(ts)) > MAX_SKEW_S) return false;
  const hex = sig.replace(/^(sha256|v1)=/, '');
  return safeEqual(hex, hmacSha256(secret, `${ts}.${body}`));
}

/** A link code naming a Chat user, signed with the server secret, valid for an hour. */
export function linkCode(ctx: Ctx, chatUserId: string, chatUserName: string, now = Date.now()) {
  const payload = Buffer.from(
    JSON.stringify({ u: chatUserId, n: chatUserName.slice(0, 120), e: now + LINK_TTL_MS }),
  ).toString('base64url');
  return `${payload}.${hmacSha256(ctx.config.secret, `chat-link:${payload}`, 'base64url')}`;
}

function readLinkCode(ctx: Ctx, code: string) {
  const [payload, mac] = code.split('.');
  if (!payload || !mac) return null;
  if (!safeEqual(mac, hmacSha256(ctx.config.secret, `chat-link:${payload}`, 'base64url')))
    return null;
  try {
    const v = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u: string;
      n: string;
      e: number;
    };
    if (typeof v.u !== 'string' || typeof v.e !== 'number' || v.e < Date.now()) return null;
    return v;
  } catch {
    return null;
  }
}

const ephemeral = (text: string) => ({ response_type: 'ephemeral' as const, text });

/** Accepts a proof id or a pasted proof URL. */
export function proofIdFrom(arg: string) {
  const t = arg.trim();
  const m = /\/proofs\/([0-9A-Za-z]{10,64})/.exec(t);
  if (m) return m[1]!;
  return /^[0-9A-Za-z]{10,64}$/.test(t) ? t : null;
}

const HELP = [
  `**/proof** connects this chat to ${product.name}.`,
  '- `/proof inbox`: proofs waiting for your decision',
  '- `/proof approve <proof link or id>`: open the proof to confirm your approval',
  '- `/proof help`: this list',
].join('\n');

async function runCommand(ctx: Ctx, p: ChatCommandPayload) {
  const [verb = 'help', ...rest] = p.text.trim().split(/\s+/).filter(Boolean);
  const v = verb.toLowerCase();
  if (v === 'help' || v === '') return ephemeral(HELP);
  if (v !== 'inbox' && v !== 'approve')
    return ephemeral(`I don’t know “${verb.slice(0, 40)}”.\n\n${HELP}`);

  const link = await ctx.db
    .selectFrom('chat_links as l')
    .innerJoin('users as u', 'u.id', 'l.user_id')
    .selectAll('u')
    .where('l.chat_user_id', '=', p.user_id)
    .executeTakeFirst();
  if (!link || link.deactivated_at || link.role === 'bot') {
    const url = `${ctx.config.publicUrl}/chat/link#c=${linkCode(ctx, p.user_id, p.user_name)}`;
    return ephemeral(
      `First, connect your chat account to ${product.name}: ${url}\nThe link works for an hour. Then run the command again.`,
    );
  }

  if (v === 'inbox') {
    const { items } = await listMyReviews(ctx, link);
    if (!items.length) return ephemeral('Nothing is waiting for your decision.');
    const lines = items.slice(0, INBOX_LINES).map((r) => {
      const due = r.stage.dueAt
        ? r.overdue
          ? `overdue since ${r.stage.dueAt.slice(0, 10)}`
          : `due ${r.stage.dueAt.slice(0, 10)}`
        : 'no due date';
      return `- [${r.proof.name}](${ctx.config.publicUrl}/proofs/${r.proof.id}?panel=review) in ${r.projectName}, ${r.stage.name}: ${due}`;
    });
    const more =
      items.length > INBOX_LINES
        ? `\n…and ${items.length - INBOX_LINES} more in My reviews: ${ctx.config.publicUrl}/reviews`
        : '';
    const n = items.length;
    return ephemeral(
      `${n} ${n === 1 ? 'proof is' : 'proofs are'} waiting for your decision:\n${lines.join('\n')}${more}`,
    );
  }

  // approve
  const proofId = proofIdFrom(rest.join(' '));
  if (!proofId) return ephemeral('Add the proof’s link or id: `/proof approve <link>`');
  const pa = await proofAccess(ctx, userPrincipal(link), proofId).catch(() => null);
  if (!pa) return ephemeral('I can’t find that proof, or you don’t have access to it.');
  return ephemeral(
    `Open **${pa.proof.name}** to confirm your approval: ${ctx.config.publicUrl}/proofs/${proofId}?panel=review&decide=approved\nNothing is recorded until you confirm there.`,
  );
}

export function chatSlashRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/integrations/chat',
    summary: 'The Chat slash command’s settings: the URL to register in Chat, and whether it’s on',
    tags: ['integrations'],
    auth: 'admin',
    handler: async (): Promise<ChatIntegration> => {
      const linked = await ctx.db
        .selectFrom('chat_links')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .executeTakeFirst();
      return {
        commandUrl: `${ctx.config.publicUrl}${commandPath}`,
        configured: !!(await slashSecret(ctx)),
        linkedPeople: Number(linked?.n ?? 0),
      };
    },
  });

  route(app, ctx, {
    method: 'PUT',
    url: '/integrations/chat',
    summary: 'Save the signing secret Chat showed for `/proof` (empty turns the command off)',
    tags: ['integrations'],
    auth: 'admin',
    body: ChatSettingsInput,
    handler: async ({ user, body, ip }) => {
      if (body.slashSecret) {
        if (body.slashSecret.length < 16)
          throw badRequest('That doesn’t look like a Chat signing secret. Copy the whole value.');
        const value = encryptAtRest(ctx.config.secret, body.slashSecret);
        await ctx.db
          .insertInto('kv')
          .values({ key: SECRET_KEY, value, expires_at: null })
          .onConflict((oc) => oc.column('key').doUpdateSet({ value, expires_at: null }))
          .execute();
      } else await ctx.db.deleteFrom('kv').where('key', '=', SECRET_KEY).execute();
      await audit(ctx, {
        actorId: user.id,
        action: body.slashSecret ? 'chat.command.configured' : 'chat.command.removed',
        targetType: 'org',
        ip,
      });
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/integrations/chat/command',
    summary:
      'Called by Chat for `/proof` (signed with the secret you saved). Answers in Chat’s slash-command format.',
    tags: ['integrations'],
    auth: 'none',
    rateLimit: { max: 60, timeWindow: '1 minute' },
    handler: async ({ req }) => {
      const secret = await slashSecret(ctx);
      if (!secret) throw unauthorized('The chat command isn’t set up here.');
      const ok = verifyChatSignature(
        secret,
        JSON.stringify(req.body ?? {}),
        req.headers[product.timestampHeader.toLowerCase()] as string | undefined,
        req.headers[product.signatureHeader.toLowerCase()] as string | undefined,
      );
      if (!ok) throw unauthorized('Bad or missing signature');
      const parsed = ChatCommandPayload.safeParse(req.body ?? {});
      if (!parsed.success) throw badRequest('Not a slash command payload');
      return runCommand(ctx, parsed.data);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/integrations/chat/link',
    summary: 'Link the Chat account named in a `/proof` connect link to you',
    tags: ['integrations'],
    scope: 'session',
    body: LinkChatInput,
    handler: async ({ user, body, ip }) => {
      const v = readLinkCode(ctx, body.code);
      if (!v)
        throw badRequest('This link has expired or isn’t valid. Run the command in chat again.');
      const row = { user_id: user.id, chat_user_name: v.n, created_at: nowIso() };
      await ctx.db
        .insertInto('chat_links')
        .values({ chat_user_id: v.u, ...row })
        .onConflict((oc) => oc.column('chat_user_id').doUpdateSet(row))
        .execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'chat.linked',
        targetType: 'user',
        targetId: user.id,
        ip,
        metadata: { chatUser: v.n },
      });
      return { chatUserName: v.n };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/integrations/chat/link',
    summary: 'Who a connect link names (to show before linking)',
    tags: ['integrations'],
    scope: 'session',
    query: LinkChatInput,
    handler: async ({ query }) => {
      const v = readLinkCode(ctx, query.code);
      if (!v)
        throw badRequest('This link has expired or isn’t valid. Run the command in chat again.');
      return { chatUserName: v.n };
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/integrations/chat/link',
    summary: 'Unlink your Chat account(s)',
    tags: ['integrations'],
    scope: 'session',
    handler: async ({ user }) => {
      await ctx.db.deleteFrom('chat_links').where('user_id', '=', user.id).execute();
    },
  });
}
