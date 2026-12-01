// SPDX-License-Identifier: AGPL-3.0-only
// In-process periodic jobs (single node; no external queue). Every job is safe to run twice.
// The persisted render/notification queue (core-jobs, PRD §8.6) arrives in M1.
import type { Ctx } from '../context.js';
import { nowIso } from '../lib/time.js';

export async function cleanupExpired(ctx: Ctx) {
  const now = nowIso();
  await ctx.db.deleteFrom('sessions').where('expires_at', '<', now).execute();
  await ctx.db.deleteFrom('kv').where('expires_at', '<', now).execute();
}

interface Job {
  name: string;
  everyMs: number;
  run: (ctx: Ctx) => Promise<void>;
}

const JOBS: Job[] = [{ name: 'cleanup-expired', everyMs: 60 * 60_000, run: cleanupExpired }];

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
