// SPDX-License-Identifier: AGPL-3.0-only
// Runs one render job in a child process with hard limits (ADR 0007): a wall-clock timeout,
// a JavaScript heap cap, a resident-memory watchdog, and an empty environment. The parent never
// parses the file; it only receives a typed result or a typed error.
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerJob, WorkerMessage, RenderOutput, Progress } from './types.js';
import { RenderError } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const compiled = path.join(here, 'worker.js');
// From source (dev and tests) the worker runs through tsx from the server package root.
const fromSource = !existsSync(compiled);
const workerFile = fromSource ? path.join(here, 'worker.ts') : compiled;
const packageRoot = path.resolve(here, '../../..');

export interface RunLimits {
  timeoutS: number;
  memoryMb: number;
}

const running = new Set<ChildProcess>();

/** Kill every running worker (server shutdown). Their jobs are re-queued by the lease. */
export function killAllWorkers() {
  for (const c of running) c.kill('SIGKILL');
  running.clear();
}

export function runIsolated(
  job: WorkerJob,
  limits: RunLimits,
  onProgress: Progress,
): Promise<RenderOutput> {
  return new Promise<RenderOutput>((resolve, reject) => {
    const child = fork(workerFile, [], {
      cwd: packageRoot,
      execArgv: [
        ...(fromSource ? ['--import', 'tsx'] : []),
        `--max-old-space-size=${limits.memoryMb}`,
        '--disallow-code-generation-from-strings',
      ],
      // No secrets, no database URL, no proxy settings: an empty environment.
      env: { NODE_ENV: 'production', PATH: process.env.PATH ?? '' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      serialization: 'advanced',
    });
    running.add(child);
    let settled = false;
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      running.delete(child);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      fn();
    };
    const fail = (code: RenderError['code'], detail: Record<string, unknown> = {}) =>
      finish(() => reject(new RenderError(code, detail)));
    const timer = setTimeout(
      () => fail('timeout', { seconds: limits.timeoutS }),
      limits.timeoutS * 1000,
    );
    // Native memory (libvips, canvas) isn't bounded by the heap cap; allow some headroom.
    const rssCap = (limits.memoryMb + 512) * 1024 * 1024;

    child.on('message', (m: WorkerMessage) => {
      if (m.type === 'progress') onProgress(m.progress, m.stage);
      else if (m.type === 'rss') {
        if (m.rss > rssCap)
          fail('crashed', { reason: 'memory', rssMb: Math.round(m.rss / 1048576) });
      } else if (m.type === 'done') finish(() => resolve(m.output));
      else if (m.type === 'error') fail(m.code, m.detail);
    });
    child.on('error', (err) => fail('crashed', { reason: err.message.slice(0, 200) }));
    child.on('exit', (code, signal) =>
      fail('crashed', {
        exitCode: code,
        signal,
        reason: /heap out of memory/i.test(stderr)
          ? 'memory'
          : stderr.trim().split('\n').pop()?.slice(0, 200),
      }),
    );
    child.send(job);
  });
}
