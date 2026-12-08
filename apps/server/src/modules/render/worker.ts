// SPDX-License-Identifier: AGPL-3.0-only
// Render worker: a child process that parses one hostile file and exits (ADR 0007). It receives
// a source path, an output directory and limits over IPC. It never touches the database, holds
// no secrets and starts with an empty environment. Any crash here can't reach the server.
import type { RenderErrorCode } from '@opensuite/proof-shared';
import { renderImage, renderJpegThumb } from './renderers/image.js';
import { renderMedia } from './renderers/media.js';
import { renderPdf } from './renderers/pdf.js';
import { renderPsd } from './renderers/psd.js';
import { renderSvg } from './renderers/svg.js';
import { RenderError, type RenderOutput, type WorkerJob, type WorkerMessage } from './types.js';

const send = (m: WorkerMessage) =>
  new Promise<void>((resolve) => {
    if (!process.send) return resolve();
    process.send(m, undefined, {}, () => resolve());
  });

async function run(job: WorkerJob): Promise<RenderOutput> {
  if (
    job.renderer === 'image' ||
    job.renderer === 'svg' ||
    job.renderer === 'psd' ||
    job.renderer === 'media' ||
    job.renderer === 'jpeg'
  ) {
    const sharp = (await import('sharp')).default;
    // One libvips thread per job: the parent runs several jobs side by side.
    sharp.concurrency(1);
    sharp.cache(false);
  }
  let last = 0;
  const progress = (p: number, stage: string) => {
    const now = Date.now();
    if (now - last < 250 && p < 1) return;
    last = now;
    void send({ type: 'progress', progress: Math.max(0, Math.min(1, p)), stage });
  };
  switch (job.renderer) {
    case 'image':
      return renderImage(job.src, job.format, job.limits, job.outDir, progress);
    case 'svg':
      return renderSvg(job.src, job.limits, job.outDir, progress);
    case 'pdf':
      return renderPdf(job.src, job.limits, job.outDir, progress);
    case 'psd':
      return renderPsd(job.src, job.format, job.limits, job.outDir, progress);
    case 'media':
      if (!job.ffmpeg) throw new RenderError('needs_ffmpeg');
      return renderMedia(job.src, job.format, job.ffmpeg, job.outDir, progress);
    case 'jpeg':
      return renderJpegThumb(job.src, job.outDir);
  }
}

// Report memory so the parent can stop a job whose native allocations outgrow the cap
// (--max-old-space-size only bounds the JavaScript heap).
const rss = setInterval(() => void send({ type: 'rss', rss: process.memoryUsage.rss() }), 200);
rss.unref();

process.once('message', async (job: WorkerJob) => {
  try {
    const output = await run(job);
    await send({ type: 'done', output });
  } catch (err) {
    const e =
      err instanceof RenderError
        ? err
        : new RenderError('corrupt', {
            reason: String((err as Error)?.message ?? err).slice(0, 200),
          });
    await send({ type: 'error', code: e.code as RenderErrorCode, detail: e.detail });
  } finally {
    clearInterval(rss);
    process.exit(0);
  }
});

// Errors thrown from inside parser callbacks: report them as a damaged file, then exit.
for (const ev of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(ev, (err) => {
    void send({
      type: 'error',
      code: 'corrupt',
      detail: { reason: String((err as Error)?.message ?? err).slice(0, 200) },
    }).finally(() => process.exit(0));
  });
}
