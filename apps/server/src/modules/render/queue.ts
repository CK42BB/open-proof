// SPDX-License-Identifier: AGPL-3.0-only
// The persisted render queue (PRD §8.6 step 2). Jobs live in `render_jobs`, so they survive a
// restart; a claimed job holds a lease (`locked_until`) and goes back to the queue if the server
// dies mid-job. Each job runs in an isolated child process (runner.ts).
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RenderErrorCode } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type { DB } from '../../db/index.js';
import type { ProofVersionsTable, RenderJobsTable, RenditionsTable } from '../../db/schema.js';
import { ulid } from '../../lib/ids.js';
import { isoIn, nowIso } from '../../lib/time.js';
import { publishToProof } from '../../realtime/publish.js';
import { kindFor, publishProof, renditionPrefix, versionDto } from '../proofs/service.js';
import { killAllWorkers, runIsolated } from './runner.js';
import { rendererFor, type Format } from './sniff.js';
import { RenderError, TRANSIENT, type OutFile, type RenderOutput } from './types.js';
import { webhookEvents } from '../integrations/events.js';

/** Total attempts for a transient failure (a timeout or a crash gets one more try). */
export const MAX_ATTEMPTS = 2;
const BACKOFF_MS = [10_000, 60_000, 300_000];

type ReadyHook = (versionId: string) => Promise<void>;

/** Queue a render job for a version. It runs when a server's queue is started (CLI imports too). */
export async function enqueueRender(db: DB, versionId: string) {
  await db
    .insertInto('render_jobs')
    .values({
      id: ulid(),
      version_id: versionId,
      kind: 'render',
      status: 'queued',
      attempts: 0,
      run_after: nowIso(),
      locked_until: null,
      started_at: null,
      finished_at: null,
      error: null,
      worker_id: null,
      created_at: nowIso(),
    })
    .execute();
}

export class RenderQueue {
  private active = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private hooks: ReadyHook[] = [];
  private waiters: Array<() => void> = [];
  private claiming = false;

  constructor(private ctx: Ctx) {}

  /** Called after a version becomes ready (carry-forward, notifications later). */
  onReady(hook: ReadyHook) {
    this.hooks.push(hook);
  }

  async enqueue(versionId: string, db = this.ctx.db) {
    await enqueueRender(db, versionId);
  }

  async start() {
    this.stopped = false;
    // Resume jobs whose lease ran out (the server stopped while they were running).
    await this.ctx.db
      .updateTable('render_jobs')
      .set({ status: 'queued', locked_until: null })
      .where('status', '=', 'running')
      .where('locked_until', '<', nowIso())
      .execute();
    this.timer = setInterval(() => this.kick(), 2000);
    this.timer.unref();
    this.kick();
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    killAllWorkers();
    // Let in-flight jobs record that they go back to the queue before the database closes.
    const deadline = Date.now() + 5000;
    while (this.active > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  }

  /**
   * Resolves when no job is running and none is ready to run (tests and the CLI use it).
   * With `includeDelayed`, also waits for retries scheduled in the future.
   */
  async idle(timeoutMs = 60_000, opts: { includeDelayed?: boolean } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.active === 0) {
        let q = this.ctx.db
          .selectFrom('render_jobs')
          .select('id')
          .where('status', 'in', ['queued', 'running']);
        if (!opts.includeDelayed) q = q.where('run_after', '<=', nowIso());
        const next = await q.executeTakeFirst();
        if (!next) return;
        this.kick();
      }
      if (Date.now() > deadline) throw new Error('render queue did not go idle');
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 100);
      });
    }
  }

  kick() {
    if (this.stopped || this.claiming) return;
    this.claiming = true;
    void this.fill().finally(() => (this.claiming = false));
  }

  private async fill() {
    while (!this.stopped && this.active < this.ctx.config.render.concurrency) {
      const job = await this.claim();
      if (!job) return;
      this.active++;
      void this.process(job)
        .catch((err) =>
          this.ctx.log.error({ err, jobId: job.id }, 'render job failed unexpectedly'),
        )
        .finally(() => {
          this.active--;
          this.waiters.splice(0).forEach((w) => w());
          this.kick();
        });
    }
  }

  private async claim(): Promise<RenderJobsTable | null> {
    for (let i = 0; i < 5; i++) {
      const next = await this.ctx.db
        .selectFrom('render_jobs')
        .selectAll()
        .where('status', '=', 'queued')
        .where('run_after', '<=', nowIso())
        .orderBy('created_at')
        .limit(1)
        .executeTakeFirst();
      if (!next) return null;
      const lease = isoIn((this.ctx.config.render.timeoutS + 120) * 1000);
      const r = await this.ctx.db
        .updateTable('render_jobs')
        .set({
          status: 'running',
          attempts: next.attempts + 1,
          locked_until: lease,
          started_at: nowIso(),
          worker_id: String(process.pid),
        })
        .where('id', '=', next.id)
        .where('status', '=', 'queued')
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 1)
        return { ...next, attempts: next.attempts + 1, status: 'running' };
    }
    return null;
  }

  private async process(job: RenderJobsTable) {
    const { ctx } = this;
    const version = await ctx.db
      .selectFrom('proof_versions')
      .selectAll()
      .where('id', '=', job.version_id)
      .executeTakeFirst();
    const proof = version
      ? await ctx.db
          .selectFrom('proofs')
          .select(['id', 'project_id'])
          .where('id', '=', version.proof_id)
          .executeTakeFirst()
      : undefined;
    if (!version || !proof) {
      await this.finishJob(job.id, 'done', null);
      return;
    }
    const renderer = rendererFor(version.format as Format);
    if (!renderer) {
      await this.fail(job, version, proof.project_id, new RenderError('unsupported_format'));
      return;
    }
    if (renderer === 'media' && !ctx.config.ffmpeg) {
      // No server decoders (ADR 0008): the uploader's browser (or the first internal viewer)
      // reads the file and sends poster, scrub thumbnails, waveform and metadata.
      await ctx.db
        .updateTable('proof_versions')
        .set({ render_status: 'needs_client', render_error_code: null, render_error_detail: null })
        .where('id', '=', version.id)
        .execute();
      await this.finishJob(job.id, 'done', null);
      const v = await versionDto(ctx, version.id);
      await publishToProof(ctx, proof, 'render.progress', {
        versionId: v.id,
        proofId: proof.id,
        progress: 0,
        stage: 'needs_client',
      });
      await publishProof(ctx, proof.id, 'proof.updated');
      return;
    }
    await ctx.db
      .updateTable('proof_versions')
      .set({ render_status: 'processing' })
      .where('id', '=', version.id)
      .execute();
    let lastSent = 0;
    const progress = (p: number, stage: string) => {
      const now = Date.now();
      if (now - lastSent < 500 && p < 1) return;
      lastSent = now;
      void publishToProof(ctx, proof, 'render.progress', {
        versionId: version.id,
        proofId: proof.id,
        progress: p,
        stage,
      }).catch(() => {});
    };
    progress(0, 'start');

    const tmp = path.join(ctx.config.dataDir, 'tmp', `render-${job.id}`);
    const outDir = path.join(tmp, 'out');
    try {
      await mkdir(outDir, { recursive: true });
      let src: string;
      if (ctx.storage.localPath) src = ctx.storage.localPath(version.source_key);
      else {
        src = path.join(tmp, 'source');
        const { createWriteStream } = await import('node:fs');
        const { pipeline } = await import('node:stream/promises');
        await pipeline(await ctx.storage.get(version.source_key), createWriteStream(src));
      }
      const output = await runIsolated(
        {
          renderer,
          format: version.format as Format,
          src,
          outDir,
          limits: {
            maxInputMp: ctx.config.render.maxInputMp,
            maxPdfPages: ctx.config.render.maxPdfPages,
          },
          ...(renderer === 'media' && ctx.config.ffmpeg
            ? {
                ffmpeg: {
                  ffmpeg: ctx.config.ffmpeg.ffmpeg,
                  ffprobe: ctx.config.ffmpeg.ffprobe,
                  alwaysProxy: ctx.config.ffmpeg.alwaysProxy,
                },
              }
            : {}),
        },
        {
          timeoutS:
            renderer === 'media' && ctx.config.ffmpeg
              ? ctx.config.ffmpeg.timeoutS
              : ctx.config.render.timeoutS,
          memoryMb: ctx.config.render.memoryMb,
        },
        progress,
      );
      if (this.stopped) return this.requeue(job);
      await this.store(job, version, outDir, output);
      await this.finishJob(job.id, 'done', null);
      await this.ready(version.id, proof);
    } catch (err) {
      if (this.stopped) return this.requeue(job);
      const e =
        err instanceof RenderError
          ? err
          : new RenderError('internal', {
              reason: String((err as Error)?.message ?? err).slice(0, 200),
            });
      if (!(err instanceof RenderError)) ctx.log.error({ err, jobId: job.id }, 'render job error');
      const transient = TRANSIENT.has(e.code) || e.code === 'internal';
      if (transient && job.attempts < MAX_ATTEMPTS) {
        await ctx.db
          .updateTable('render_jobs')
          .set({
            status: 'queued',
            locked_until: null,
            run_after: isoIn(BACKOFF_MS[job.attempts - 1] ?? 300_000),
            error: e.code,
          })
          .where('id', '=', job.id)
          .execute();
        await ctx.db
          .updateTable('proof_versions')
          .set({ render_status: 'queued' })
          .where('id', '=', version.id)
          .execute();
        return;
      }
      await this.fail(job, version, proof.project_id, e);
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Announce a version that just became ready, then run the ready hooks (carry-forward…). */
  async ready(versionId: string, proof: { id: string; project_id: string }) {
    const { ctx } = this;
    const v = await versionDto(ctx, versionId);
    await publishToProof(ctx, proof, 'render.ready', { version: v });
    await webhookEvents.versionEvent(ctx, 'render.ready', versionId);
    await publishProof(ctx, proof.id, 'proof.updated');
    for (const hook of this.hooks)
      await hook(versionId).catch((err) => ctx.log.error({ err, versionId }, 'render hook failed'));
  }

  private async requeue(job: RenderJobsTable) {
    await this.ctx.db
      .updateTable('render_jobs')
      .set({ status: 'queued', locked_until: null, attempts: Math.max(0, job.attempts - 1) })
      .where('id', '=', job.id)
      .execute();
  }

  private async fail(
    job: RenderJobsTable,
    version: ProofVersionsTable,
    projectId: string,
    e: RenderError,
  ) {
    const code: RenderErrorCode = e.code;
    await this.ctx.db
      .updateTable('proof_versions')
      .set({
        render_status: 'failed',
        render_error_code: code,
        render_error_detail: JSON.stringify(e.detail ?? {}),
      })
      .where('id', '=', version.id)
      .execute();
    await this.finishJob(job.id, 'failed', code);
    const v = await versionDto(this.ctx, version.id);
    await publishToProof(
      this.ctx,
      { id: version.proof_id, project_id: projectId },
      'render.failed',
      { version: v },
    );
    await webhookEvents.versionEvent(this.ctx, 'render.failed', version.id);
    await publishProof(this.ctx, version.proof_id, 'proof.updated');
  }

  private async finishJob(id: string, status: 'done' | 'failed', error: string | null) {
    await this.ctx.db
      .updateTable('render_jobs')
      .set({ status, error, finished_at: nowIso(), locked_until: null })
      .where('id', '=', id)
      .execute();
  }

  /** Store renditions, then swap the rows and the version's metadata in one transaction. */
  private async store(
    job: RenderJobsTable,
    version: ProofVersionsTable,
    outDir: string,
    output: RenderOutput,
  ) {
    const { ctx } = this;
    const prefix = renditionPrefix(version.proof_id, version.number, job.id);
    const rows: RenditionsTable[] = [];
    const now = nowIso();
    for (const f of output.files) {
      // Sizes feed the storage figures on the administration overview (PRD C-1).
      const size = (await stat(path.join(outDir, f.path)).catch(() => null))?.size ?? 0;
      await ctx.storage.putFile(prefix + f.path, path.join(outDir, f.path), f.mime, { move: true });
      const stored = f.kind === 'tiles' ? await this.storeTiles(prefix, outDir, f) : null;
      const tiles = stored?.count ?? 0;
      rows.push({
        id: ulid(),
        version_id: version.id,
        kind: f.kind,
        page: f.page,
        variant: 'default',
        storage_key: prefix + f.path,
        width: f.width ?? null,
        height: f.height ?? null,
        bytes: size + (stored?.bytes ?? 0),
        mime: f.mime,
        produced_by: 'server',
        meta_json: JSON.stringify({ ...(f.meta ?? {}), ...(tiles ? { tiles } : {}) }),
        created_at: now,
      });
    }
    const m = output.meta;
    const previousRev = version.render_rev;
    await ctx.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('renditions').where('version_id', '=', version.id).execute();
      if (rows.length) await trx.insertInto('renditions').values(rows).execute();
      await trx
        .updateTable('proof_versions')
        .set({
          render_status: 'ready',
          render_error_code: null,
          render_error_detail: null,
          render_warnings: JSON.stringify(m.warnings),
          render_rev: job.id,
          page_count: m.pageCount,
          width: m.width,
          height: m.height,
          color_mode: m.colorMode,
          icc_profile_name: m.iccProfileName,
          dpi: m.dpi,
          bit_depth: m.bitDepth,
          page_sizes_json: JSON.stringify(m.pageSizes),
          ...(m.media !== undefined
            ? { media_json: m.media ? JSON.stringify(m.media) : null }
            : {}),
        })
        .where('id', '=', version.id)
        .execute();
      const proof = await trx
        .selectFrom('proofs')
        .select('current_version_id')
        .where('id', '=', version.proof_id)
        .executeTakeFirst();
      if (proof?.current_version_id === version.id)
        await trx
          .updateTable('proofs')
          .set({ kind: kindFor(version.format, m.media ?? null), updated_at: now })
          .where('id', '=', version.proof_id)
          .execute();
    });
    if (previousRev && previousRev !== job.id)
      await ctx.storage
        .deletePrefix(renditionPrefix(version.proof_id, version.number, previousRev))
        .catch(() => {});
  }

  private async storeTiles(prefix: string, outDir: string, f: OutFile) {
    const dir = f.path.replace(/\.dzi$/, '_files');
    let count = 0;
    let bytes = 0;
    const entries = await readdir(path.join(outDir, dir), { recursive: true, withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile()) continue;
      const abs = path.join(e.parentPath, e.name);
      const rel = path.relative(outDir, abs).split(path.sep).join('/');
      bytes += (await stat(abs).catch(() => null))?.size ?? 0;
      await this.ctx.storage.putFile(prefix + rel, abs, 'image/webp', { move: true });
      count += 1;
    }
    return { count, bytes };
  }
}
