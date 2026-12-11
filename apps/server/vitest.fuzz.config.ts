// SPDX-License-Identifier: AGPL-3.0-only
// Fuzz run for the render pipeline: `pnpm test:fuzz` (FUZZ_CASES, FUZZ_SEED).
import { defineConfig } from 'vitest/config';

// About 0.2 s a case on a laptop and 2–4× that on a CI runner: allow 1.2 s a case, at least
// 10 minutes. A fixed 30 minutes made every 5,000-case nightly run time out before finishing.
const cases = Number(process.env.FUZZ_CASES ?? 200);
const testTimeout = Math.max(10 * 60_000, Math.ceil(cases * 1_200));

export default defineConfig({
  test: {
    include: ['src/**/*.fuzz.ts'],
    testTimeout,
    hookTimeout: 120_000,
    pool: 'forks',
  },
});
