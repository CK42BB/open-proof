// SPDX-License-Identifier: AGPL-3.0-only
// Prometheus metrics (PRD §7 Observability), computed from the database on each scrape: the
// render queue by state, finished renders by format and outcome, render time by format (last
// 24 hours), and a few counts. Off unless the operator sets <PREFIX>METRICS=true.
import { product } from '@opensuite/brand';
import { sql } from 'kysely';
import type { Ctx } from '../context.js';

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

export async function metricsText(ctx: Ctx): Promise<string> {
  const p = product.code;
  const out: string[] = [];
  const metric = (name: string, type: 'gauge' | 'counter', help: string) => {
    out.push(`# HELP ${p}_${name} ${help}`, `# TYPE ${p}_${name} ${type}`);
  };
  const line = (name: string, labels: Record<string, string>, value: number) => {
    const l = Object.entries(labels)
      .map(([k, v]) => `${k}="${esc(v)}"`)
      .join(',');
    out.push(`${p}_${name}${l ? `{${l}}` : ''} ${Number.isFinite(value) ? value : 0}`);
  };

  const queue = await ctx.db
    .selectFrom('render_jobs')
    .select(['status', (eb) => eb.fn.countAll<number>().as('n')])
    .where('status', 'in', ['queued', 'running'])
    .groupBy('status')
    .execute();
  metric('render_queue_jobs', 'gauge', 'Render jobs waiting or running');
  for (const s of ['queued', 'running'])
    line('render_queue_jobs', { status: s }, Number(queue.find((q) => q.status === s)?.n ?? 0));

  const done = await ctx.db
    .selectFrom('render_jobs as j')
    .innerJoin('proof_versions as v', 'v.id', 'j.version_id')
    .select(['v.format', 'j.status', (eb) => eb.fn.countAll<number>().as('n')])
    .where('j.status', 'in', ['done', 'failed'])
    .groupBy(['v.format', 'j.status'])
    .execute();
  metric('render_jobs_total', 'counter', 'Finished render jobs by file format and outcome');
  for (const d of done)
    line('render_jobs_total', { format: d.format, status: d.status }, Number(d.n));

  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const recent = await ctx.db
    .selectFrom('render_jobs as j')
    .innerJoin('proof_versions as v', 'v.id', 'j.version_id')
    .select(['v.format', 'j.started_at', 'j.finished_at'])
    .where('j.status', '=', 'done')
    .where('j.finished_at', '>', since)
    .where('j.started_at', 'is not', null)
    .limit(50_000)
    .execute();
  const byFormat = new Map<string, { sum: number; n: number }>();
  for (const r of recent) {
    const s = (Date.parse(r.finished_at!) - Date.parse(r.started_at!)) / 1000;
    if (!(s >= 0)) continue;
    const m = byFormat.get(r.format) ?? { sum: 0, n: 0 };
    m.sum += s;
    m.n += 1;
    byFormat.set(r.format, m);
  }
  metric('render_seconds_last_24h_sum', 'gauge', 'Total render time over the last 24 hours');
  for (const [format, m] of byFormat)
    line('render_seconds_last_24h_sum', { format }, Math.round(m.sum * 1000) / 1000);
  metric('render_seconds_last_24h_count', 'gauge', 'Renders finished over the last 24 hours');
  for (const [format, m] of byFormat) line('render_seconds_last_24h_count', { format }, m.n);

  const counts = await sql<{ k: string; n: number }>`
    SELECT 'projects' AS k, COUNT(*) AS n FROM projects
    UNION ALL SELECT 'proofs', COUNT(*) FROM proofs
    UNION ALL SELECT 'versions', COUNT(*) FROM proof_versions
    UNION ALL SELECT 'active_reviews', COUNT(*) FROM proof_stages WHERE status = 'active'
    UNION ALL SELECT 'overdue_reviews', COUNT(*) FROM proof_stages
      WHERE status = 'active' AND due_at IS NOT NULL AND due_at < ${new Date().toISOString()}`.execute(
    ctx.db,
  );
  metric('objects', 'gauge', 'Counts of projects, proofs, versions and running reviews');
  for (const c of counts.rows) line('objects', { kind: c.k }, Number(c.n));
  return `${out.join('\n')}\n`;
}
