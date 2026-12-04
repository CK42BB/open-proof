// SPDX-License-Identifier: AGPL-3.0-only
// Side effects that must not slow down or fail an HTTP response: email, Web Push, Chat posts.
// Single node, in process: a task that fails is logged, never retried blindly. Tests call
// idle() to wait for everything queued so far.
import type { FastifyBaseLogger } from 'fastify';

export class Tasks {
  private pending = new Set<Promise<void>>();
  constructor(private log: FastifyBaseLogger) {}

  run(name: string, fn: () => Promise<unknown>) {
    const p: Promise<void> = Promise.resolve()
      .then(fn)
      .then(
        () => undefined,
        (err) => this.log.warn({ err, task: name }, 'background task failed'),
      )
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  async idle() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }
}
