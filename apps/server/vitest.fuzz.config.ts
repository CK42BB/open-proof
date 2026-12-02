// SPDX-License-Identifier: AGPL-3.0-only
// Fuzz run for the render pipeline: `pnpm test:fuzz` (FUZZ_CASES, FUZZ_SEED).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.fuzz.ts'],
    testTimeout: 30 * 60_000,
    hookTimeout: 120_000,
    pool: 'forks',
  },
});
