// SPDX-License-Identifier: AGPL-3.0-only
// In-process periodic jobs (single node; no external queue). Every job is safe to run twice.
// Renders have their own persisted queue (modules/render/queue.ts).
import type { Ctx } from '../context.js';
import { cleanupUploads } from '../modules/uploads/routes.js';
import { sendDigests } from '../modules/notifications/service.js';
import { nowIso } from '../lib/time.js';
import { indexPdfText } from '../modules/search/service.js';
import { runRetention } from './retention.js';
import { sendReminders } from './workflow.js';
import { webhookTick } from '../modules/integrations/webhooks.js';
import { importTick } from '../modules/import/service.js';

export async function cleanupExpired(ctx: Ctx) {
  const now = nowIso();
  await ctx.db.deleteFrom('sessions').where('expires_at', '<', now).execute();
  await ctx.db.deleteFrom('kv').where('expires_at', '<', now).execute();
  await ctx.db.deleteFrom('guest_sessions').where('expires_at', '<', now).execute();
  await ctx.db.deleteFrom('email_codes').where('expires_at', '<', now).execute();
  await ctx.db.deleteFrom('sign_in_links').where('expires_at', '<', now).execute();
  // Guest session IPs and user agents are kept for 30 days at most (PRD privacy notes).
  const month = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();
  await ctx.db.deleteFrom('guest_sessions').where('last_seen_at', '<', month).execute();
}

interface Job {
  name: string;
  everyMs: number;
  run: (ctx: Ctx) => Promise<void>;
}

const JOBS: Job[] = [
  { name: 'cleanup-expired', everyMs: 60 * 60_000, run: cleanupExpired },
  { name: 'email-digests', everyMs: 60_000, run: sendDigests },
  { name: 'webhook-deliveries', everyMs: 30_000, run: webhookTick },
  { name: 'imports', everyMs: 60_000, run: importTick },
  {
    name: 'cleanup-uploads',
    everyMs: 60 * 60_000,
    run: async (ctx) => void (await cleanupUploads(ctx)),
  },
  {
    name: 'review-reminders',
    everyMs: 5 * 60_000,
    run: async (ctx) => void (await sendReminders(ctx)),
  },
  { name: 'retention', everyMs: 60 * 60_000, run: async (ctx) => void (await runRetention(ctx)) },
  { name: 'search-pdf-text', everyMs: 60_000, run: async (ctx) => void (await indexPdfText(ctx)) },
];

export function startScheduler(ctx: Ctx): () => void {
  const timers = JOBS.map((job) => {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await job.run(ctx);
      } catch (err) {
        ctx.log.warn({ err, job: job.name }, 'scheduled job failed');
      } finally {
        running = false;
      }
    };
    void tick();
    return setInterval(tick, job.everyMs);
  });
  return () => timers.forEach(clearInterval);
}
