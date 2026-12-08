// SPDX-License-Identifier: AGPL-3.0-only
// Outgoing webhooks (PRD I-4, SUITE-PLAN §6). An org admin registers a URL and the events it
// wants; each event becomes a delivery row, sent in the background with retries. Envelope:
// {id, type, createdAt, product, data}. Signature: X-Suite-Signature: v1=<hex HMAC-SHA256(secret,
// `${timestamp}.${body}`)>, with X-Suite-Timestamp (seconds); receivers reject anything older
// than 5 minutes. Nothing is sent unless an admin created a webhook (no outbound calls otherwise).
import type { FastifyInstance } from 'fastify';
import { brand, product } from '@opensuite/brand';
import {
  CreateWebhookInput,
  UpdateWebhookInput,
  WEBHOOK_EVENTS,
  type Webhook,
  type WebhookDelivery,
  type WebhookEvent,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { WebhookDeliveriesTable, WebhooksTable } from '../../db/schema.js';
import { decryptAtRest, encryptAtRest, hmacSha256, randomToken } from '../../lib/crypto.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { safePostJson } from '../../lib/safe-fetch.js';
import { DAY, isoIn, nowIso } from '../../lib/time.js';
import { audit } from '../admin/audit.js';

/** Minutes to wait before each retry; after the last one the delivery is marked failed. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360, 1440] as const;
/** A webhook whose deliveries keep failing is turned off, so it stops costing work. */
export const DISABLE_AFTER_FAILED_DELIVERIES = 20;
const DELIVERY_TIMEOUT_MS = 10_000;
const KEEP_DELIVERIES_DAYS = 30;

export interface Envelope {
  id: string;
  type: WebhookEvent;
  createdAt: string;
  product: string;
  data: Record<string, unknown>;
}

/** Signature headers for a body (exported for the receiver example and tests). */
export function signWebhook(secret: string, body: string, nowSec = Math.floor(Date.now() / 1000)) {
  const ts = String(nowSec);
  return {
    [product.timestampHeader.toLowerCase()]: ts,
    [product.signatureHeader.toLowerCase()]: `v1=${hmacSha256(secret, `${ts}.${body}`)}`,
  };
}

function toWebhook(w: WebhooksTable, secret?: string): Webhook {
  return {
    id: w.id,
    name: w.name,
    url: w.url,
    events: json<WebhookEvent[]>(w.events_json, []),
    projectId: w.project_id,
    active: !!w.active,
    disabledReason: w.disabled_reason,
    createdBy: w.created_by,
    createdAt: w.created_at,
    ...(secret ? { secret } : {}),
  };
}

function toDelivery(d: WebhookDeliveriesTable): WebhookDelivery {
  return {
    id: d.id,
    event: d.event,
    status: d.status as WebhookDelivery['status'],
    attempts: d.attempts,
    lastStatus: d.last_status,
    lastError: d.last_error,
    createdAt: d.created_at,
    deliveredAt: d.delivered_at,
    nextAttemptAt: d.status === 'pending' ? d.next_attempt_at : null,
  };
}

/** A proof as webhook payloads describe it. */
export async function proofRef(ctx: Ctx, proofId: string) {
  const p = await ctx.db
    .selectFrom('proofs')
    .select(['id', 'name', 'project_id', 'status'])
    .where('id', '=', proofId)
    .executeTakeFirst();
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    projectId: p.project_id,
    status: p.status,
    url: `${ctx.config.publicUrl}/proofs/${p.id}`,
  };
}

/**
 * Queue an event for every active webhook that wants it. Cheap when no webhook exists (one
 * indexed query). Never throws into the caller: webhooks must not break the action itself.
 */
export async function emitWebhook(
  ctx: Ctx,
  type: WebhookEvent,
  projectId: string,
  data: Record<string, unknown>,
) {
  try {
    const hooks = await ctx.db
      .selectFrom('webhooks')
      .select(['id', 'events_json'])
      .where('active', '=', 1)
      .where((eb) => eb.or([eb('project_id', 'is', null), eb('project_id', '=', projectId)]))
      .execute();
    const wanted = hooks.filter((h) => json<string[]>(h.events_json, []).includes(type));
    if (!wanted.length) return;
    const now = nowIso();
    const envelope: Envelope = {
      id: ulid(),
      type,
      createdAt: now,
      product: product.code,
      data: { projectId, ...data },
    };
    const payload = JSON.stringify(envelope);
    await ctx.db
      .insertInto('webhook_deliveries')
      .values(
        wanted.map((h) => ({
          id: ulid(),
          webhook_id: h.id,
          event: type,
          payload_json: payload,
          status: 'pending',
          attempts: 0,
          next_attempt_at: now,
          locked_until: null,
          last_status: null,
          last_error: null,
          created_at: now,
          delivered_at: null,
        })),
      )
      .execute();
    ctx.tasks.run('webhooks', () => deliverDue(ctx));
  } catch (err) {
    ctx.log.warn({ err, type }, 'webhook event not queued');
  }
}

/** Send what's due. Safe to run twice at once: each row is leased before it's sent. */
export async function deliverDue(ctx: Ctx, limit = 25): Promise<number> {
  const now = nowIso();
  const due = await ctx.db
    .selectFrom('webhook_deliveries')
    .selectAll()
    .where('status', '=', 'pending')
    .where('next_attempt_at', '<=', now)
    .where((eb) => eb.or([eb('locked_until', 'is', null), eb('locked_until', '<', now)]))
    .orderBy('next_attempt_at')
    .limit(limit)
    .execute();
  let sent = 0;
  for (const d of due) {
    const lease = await ctx.db
      .updateTable('webhook_deliveries')
      .set({ locked_until: isoIn(DELIVERY_TIMEOUT_MS * 3) })
      .where('id', '=', d.id)
      .where('status', '=', 'pending')
      .where((eb) => eb.or([eb('locked_until', 'is', null), eb('locked_until', '<', now)]))
      .executeTakeFirst();
    if (Number(lease.numUpdatedRows) !== 1) continue;
    await attempt(ctx, d);
    sent++;
  }
  return sent;
}

async function attempt(ctx: Ctx, d: WebhookDeliveriesTable) {
  const hook = await ctx.db
    .selectFrom('webhooks')
    .selectAll()
    .where('id', '=', d.webhook_id)
    .executeTakeFirst();
  if (!hook || !hook.active) {
    await ctx.db
      .updateTable('webhook_deliveries')
      .set({ status: 'failed', last_error: 'Webhook turned off', locked_until: null })
      .where('id', '=', d.id)
      .execute();
    return;
  }
  const secret = decryptAtRest(ctx.config.secret, hook.secret_enc);
  let status = 0;
  let error: string | null = null;
  if (!secret) error = 'The signing secret can’t be read (the server secret changed). Rotate it.';
  else {
    try {
      status = await safePostJson(hook.url, null, {
        rawBody: d.payload_json,
        allowPrivateHosts: ctx.config.outboundPrivateHosts,
        timeoutMs: DELIVERY_TIMEOUT_MS,
        userAgent: `${product.name}-Webhooks/1.0`,
        headers: {
          ...signWebhook(secret, d.payload_json),
          [`${brand.suite.headerPrefix}Event`.toLowerCase()]: d.event,
          [`${brand.suite.headerPrefix}Delivery`.toLowerCase()]: d.id,
        },
      });
      if (status < 200 || status >= 300) error = `The receiver answered HTTP ${status}`;
    } catch (err) {
      error = (err as Error).message.slice(0, 300);
    }
  }
  const attempts = d.attempts + 1;
  if (!error) {
    await ctx.db
      .updateTable('webhook_deliveries')
      .set({
        status: 'delivered',
        attempts,
        last_status: status,
        last_error: null,
        delivered_at: nowIso(),
        locked_until: null,
      })
      .where('id', '=', d.id)
      .execute();
    if (hook.consecutive_failures)
      await ctx.db
        .updateTable('webhooks')
        .set({ consecutive_failures: 0 })
        .where('id', '=', hook.id)
        .execute();
    return;
  }
  const wait = RETRY_MINUTES[attempts - 1];
  const final = wait === undefined;
  await ctx.db
    .updateTable('webhook_deliveries')
    .set({
      status: final ? 'failed' : 'pending',
      attempts,
      last_status: status || null,
      last_error: error,
      next_attempt_at: final ? d.next_attempt_at : isoIn(wait * 60_000),
      locked_until: null,
    })
    .where('id', '=', d.id)
    .execute();
  if (!final) return;
  const failures = hook.consecutive_failures + 1;
  const disable = failures >= DISABLE_AFTER_FAILED_DELIVERIES;
  await ctx.db
    .updateTable('webhooks')
    .set({
      consecutive_failures: failures,
      ...(disable
        ? {
            active: 0,
            disabled_reason: `Turned off after ${failures} deliveries failed in a row. Last error: ${error}`,
            updated_at: nowIso(),
          }
        : {}),
    })
    .where('id', '=', hook.id)
    .execute();
  if (disable)
    await audit(ctx, {
      actorId: null,
      action: 'webhook.disabled',
      targetType: 'webhook',
      targetId: hook.id,
      metadata: { failures, error },
    });
}

/** Scheduler: retries that came due, and old delivery rows removed. */
export async function webhookTick(ctx: Ctx) {
  while ((await deliverDue(ctx)) > 0) {
    /* drain */
  }
  await ctx.db
    .deleteFrom('webhook_deliveries')
    .where('created_at', '<', isoIn(-KEEP_DELIVERIES_DAYS * DAY))
    .where('status', '!=', 'pending')
    .execute();
}

async function hookRow(ctx: Ctx, id: string) {
  const w = await ctx.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirst();
  if (!w) throw notFound('Webhook');
  return w;
}

async function checkProject(ctx: Ctx, projectId: string | null | undefined) {
  if (!projectId) return;
  const p = await ctx.db
    .selectFrom('projects')
    .select('id')
    .where('id', '=', projectId)
    .executeTakeFirst();
  if (!p) throw badRequest('That project doesn’t exist.');
}

export function webhookRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/webhooks',
    summary: 'List outgoing webhooks',
    tags: ['integrations'],
    auth: 'admin',
    handler: async () =>
      (await ctx.db.selectFrom('webhooks').selectAll().orderBy('created_at', 'desc').execute()).map(
        (w) => toWebhook(w),
      ),
  });

  route(app, ctx, {
    method: 'GET',
    url: '/webhooks/events',
    summary: 'The events a webhook can subscribe to',
    tags: ['integrations'],
    auth: 'admin',
    handler: () => [...WEBHOOK_EVENTS],
  });

  route(app, ctx, {
    method: 'POST',
    url: '/webhooks',
    summary: 'Create an outgoing webhook. The signing secret is in this response only.',
    tags: ['integrations'],
    auth: 'admin',
    body: CreateWebhookInput,
    handler: async ({ user, body, ip }) => {
      await checkProject(ctx, body.projectId);
      const secret = randomToken(32);
      const now = nowIso();
      const row: WebhooksTable = {
        id: ulid(),
        name: body.name,
        url: body.url,
        secret_enc: encryptAtRest(ctx.config.secret, secret),
        events_json: JSON.stringify([...new Set(body.events)]),
        project_id: body.projectId,
        active: 1,
        consecutive_failures: 0,
        disabled_reason: null,
        created_by: user.id,
        created_at: now,
        updated_at: now,
      };
      await ctx.db.insertInto('webhooks').values(row).execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'webhook.created',
        targetType: 'webhook',
        targetId: row.id,
        ip,
        metadata: { url: body.url, events: body.events, projectId: body.projectId },
      });
      return toWebhook(row, secret);
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/webhooks/:id',
    summary: 'Change a webhook, or turn it on or off',
    tags: ['integrations'],
    auth: 'admin',
    body: UpdateWebhookInput,
    handler: async ({ user, params, body, ip }) => {
      const w = await hookRow(ctx, params.id!);
      await checkProject(ctx, body.projectId);
      await ctx.db
        .updateTable('webhooks')
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.url !== undefined ? { url: body.url } : {}),
          ...(body.events ? { events_json: JSON.stringify([...new Set(body.events)]) } : {}),
          ...(body.projectId !== undefined ? { project_id: body.projectId } : {}),
          ...(body.active !== undefined
            ? {
                active: body.active ? 1 : 0,
                ...(body.active ? { disabled_reason: null, consecutive_failures: 0 } : {}),
              }
            : {}),
          updated_at: nowIso(),
        })
        .where('id', '=', w.id)
        .execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'webhook.updated',
        targetType: 'webhook',
        targetId: w.id,
        ip,
        metadata: body,
      });
      return toWebhook(await hookRow(ctx, w.id));
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/webhooks/:id/rotate',
    summary: 'Replace the signing secret. The new secret is in this response only.',
    tags: ['integrations'],
    auth: 'admin',
    handler: async ({ user, params, ip }) => {
      const w = await hookRow(ctx, params.id!);
      const secret = randomToken(32);
      await ctx.db
        .updateTable('webhooks')
        .set({ secret_enc: encryptAtRest(ctx.config.secret, secret), updated_at: nowIso() })
        .where('id', '=', w.id)
        .execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'webhook.rotated',
        targetType: 'webhook',
        targetId: w.id,
        ip,
      });
      return toWebhook(await hookRow(ctx, w.id), secret);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/webhooks/:id/test',
    summary: 'Send a `ping` event now and report what the receiver answered',
    tags: ['integrations'],
    auth: 'admin',
    handler: async ({ params }) => {
      const w = await hookRow(ctx, params.id!);
      const secret = decryptAtRest(ctx.config.secret, w.secret_enc);
      if (!secret)
        return { ok: false, status: null, error: 'The signing secret can’t be read. Rotate it.' };
      const body = JSON.stringify({
        id: ulid(),
        type: 'ping',
        createdAt: nowIso(),
        product: product.code,
        data: { webhookId: w.id },
      });
      try {
        const status = await safePostJson(w.url, null, {
          rawBody: body,
          allowPrivateHosts: ctx.config.outboundPrivateHosts,
          timeoutMs: DELIVERY_TIMEOUT_MS,
          userAgent: `${product.name}-Webhooks/1.0`,
          headers: signWebhook(secret, body),
        });
        const ok = status >= 200 && status < 300;
        return { ok, status, error: ok ? null : `The receiver answered HTTP ${status}` };
      } catch (err) {
        return { ok: false, status: null, error: (err as Error).message.slice(0, 300) };
      }
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/webhooks/:id',
    summary: 'Delete a webhook and its delivery history',
    tags: ['integrations'],
    auth: 'admin',
    handler: async ({ user, params, ip }) => {
      const w = await hookRow(ctx, params.id!);
      await ctx.db.deleteFrom('webhooks').where('id', '=', w.id).execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'webhook.deleted',
        targetType: 'webhook',
        targetId: w.id,
        ip,
        metadata: { url: w.url },
      });
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/webhooks/:id/deliveries',
    summary: 'Recent deliveries (last 30 days, newest first)',
    tags: ['integrations'],
    auth: 'admin',
    handler: async ({ params }) => {
      const w = await hookRow(ctx, params.id!);
      return (
        await ctx.db
          .selectFrom('webhook_deliveries')
          .selectAll()
          .where('webhook_id', '=', w.id)
          .orderBy('id', 'desc')
          .limit(100)
          .execute()
      ).map(toDelivery);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/webhooks/:id/deliveries/:deliveryId/retry',
    summary: 'Send a failed delivery again now',
    tags: ['integrations'],
    auth: 'admin',
    handler: async ({ params }) => {
      const d = await ctx.db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', params.deliveryId!)
        .where('webhook_id', '=', params.id!)
        .executeTakeFirst();
      if (!d) throw notFound('Delivery');
      await ctx.db
        .updateTable('webhook_deliveries')
        .set({ status: 'pending', next_attempt_at: nowIso(), attempts: 0, locked_until: null })
        .where('id', '=', d.id)
        .execute();
      await deliverDue(ctx);
      const after = await ctx.db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', d.id)
        .executeTakeFirstOrThrow();
      return toDelivery(after);
    },
  });
}
