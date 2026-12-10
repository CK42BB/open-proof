// SPDX-License-Identifier: AGPL-3.0-only
// Administration overview and guests (PRD C-1): how much is stored, whether previews are being
// made, how many reviews are running or late, and who reviews from outside the organization.
import { statfs } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { AdminGuest, AdminOverview } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { route } from '../../lib/route.js';
import { DAY } from '../../lib/time.js';

const num = (v: unknown) => Number(v ?? 0);

export function overviewRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/admin/overview',
    summary: 'Storage, the preview queue, and counts of people, projects and reviews',
    tags: ['admin'],
    auth: 'admin',
    handler: async (): Promise<AdminOverview> => {
      const now = new Date().toISOString();
      const since = new Date(Date.now() - DAY).toISOString();
      const counts = await sql<{ k: string; n: number }>`
        SELECT 'people' AS k, COUNT(*) AS n FROM users WHERE deactivated_at IS NULL AND role <> 'bot'
        UNION ALL SELECT 'guests', COUNT(*) FROM guests WHERE erased_at IS NULL
        UNION ALL SELECT 'projects', COUNT(*) FROM projects
        UNION ALL SELECT 'proofs', COUNT(*) FROM proofs
        UNION ALL SELECT 'versions', COUNT(*) FROM proof_versions
        UNION ALL SELECT 'active', COUNT(*) FROM proof_stages WHERE status = 'active'
        UNION ALL SELECT 'overdue', COUNT(*) FROM proof_stages
          WHERE status = 'active' AND due_at IS NOT NULL AND due_at < ${now}
        UNION ALL SELECT 'originals', COALESCE(SUM(size), 0) FROM proof_versions
        UNION ALL SELECT 'renditions', COALESCE(SUM(bytes), 0) FROM renditions`.execute(ctx.db);
      const c = Object.fromEntries(counts.rows.map((r) => [r.k, num(r.n)]));

      let freeBytes: number | null = null;
      let totalBytes: number | null = null;
      if (ctx.storage.kind === 'local') {
        const s = await statfs(ctx.config.dataDir).catch(() => null);
        if (s) {
          freeBytes = Number(s.bavail) * Number(s.bsize);
          totalBytes = Number(s.blocks) * Number(s.bsize);
        }
      }

      const queue = await ctx.db
        .selectFrom('render_jobs')
        .select([
          'status',
          (eb) => eb.fn.countAll<number>().as('n'),
          (eb) => eb.fn.min('created_at').as('oldest'),
        ])
        .where('status', 'in', ['queued', 'running'])
        .groupBy('status')
        .execute();
      const finished = await ctx.db
        .selectFrom('render_jobs')
        .select(['status', 'started_at', 'finished_at'])
        .where('status', 'in', ['done', 'failed'])
        .where('finished_at', '>', since)
        .limit(50_000)
        .execute();
      const done = finished.filter((j) => j.status === 'done');
      const secs = done
        .filter((j) => j.started_at && j.finished_at)
        .map((j) => (Date.parse(j.finished_at!) - Date.parse(j.started_at!)) / 1000)
        .filter((s) => s >= 0);
      const failures = await ctx.db
        .selectFrom('render_jobs as j')
        .innerJoin('proof_versions as v', 'v.id', 'j.version_id')
        .innerJoin('proofs as p', 'p.id', 'v.proof_id')
        .select([
          'p.id as proofId',
          'p.name as proofName',
          'v.number as versionNumber',
          'v.format',
          'v.render_error_code',
          'j.error',
          'j.finished_at',
        ])
        .where('j.status', '=', 'failed')
        .orderBy('j.finished_at', 'desc')
        .limit(10)
        .execute();

      const q = (s: string) => queue.find((r) => r.status === s);
      return {
        counts: {
          people: c.people ?? 0,
          guests: c.guests ?? 0,
          projects: c.projects ?? 0,
          proofs: c.proofs ?? 0,
          versions: c.versions ?? 0,
          activeReviews: c.active ?? 0,
          overdueReviews: c.overdue ?? 0,
        },
        storage: {
          kind: ctx.storage.kind === 'local' ? 'local' : 's3',
          originalBytes: c.originals ?? 0,
          renditionBytes: c.renditions ?? 0,
          freeBytes,
          totalBytes,
        },
        renders: {
          queued: num(q('queued')?.n),
          running: num(q('running')?.n),
          done24h: done.length,
          failed24h: finished.length - done.length,
          avgSeconds24h: secs.length
            ? Math.round((secs.reduce((a, b) => a + b, 0) / secs.length) * 10) / 10
            : null,
          oldestQueuedAt: (q('queued')?.oldest as string | null | undefined) ?? null,
          recentFailures: failures.map((f) => ({
            proofId: f.proofId,
            proofName: f.proofName,
            versionNumber: f.versionNumber,
            format: f.format,
            // The typed code, never a stack trace or a path.
            error: f.render_error_code ?? 'render_failed',
            at: f.finished_at ?? '',
          })),
        },
      };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/admin/guests',
    summary: 'People outside the organization who review here, most recently active first',
    tags: ['admin'],
    auth: 'admin',
    handler: async (): Promise<{ items: AdminGuest[] }> => {
      const rows = await ctx.db
        .selectFrom('guests as g')
        .select((eb) => [
          'g.id',
          'g.name',
          'g.email',
          'g.email_verified_at',
          'g.created_at',
          eb
            .selectFrom('guest_sessions as s')
            .select((e) => e.fn.max('s.last_seen_at').as('m'))
            .whereRef('s.guest_id', '=', 'g.id')
            .as('last_seen'),
          eb
            .selectFrom('participants as p')
            .select((e) => e.fn.count<number>('p.proof_id').distinct().as('n'))
            .whereRef('p.principal_id', '=', 'g.id')
            .where('p.principal_type', '=', 'guest')
            .as('proofs'),
        ])
        .where('g.erased_at', 'is', null)
        .orderBy('g.created_at', 'desc')
        .limit(2000)
        .execute();
      const items = rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        verified: !!r.email_verified_at,
        createdAt: r.created_at,
        lastSeenAt: (r.last_seen as string | null) ?? null,
        proofCount: num(r.proofs),
      }));
      items.sort((a, b) =>
        (b.lastSeenAt ?? b.createdAt).localeCompare(a.lastSeenAt ?? a.createdAt),
      );
      return { items };
    },
  });
}
