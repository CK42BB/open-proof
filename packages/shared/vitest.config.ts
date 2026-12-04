// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from 'vitest/config';

// Authorization rules and the review state machine are pure and must stay at 100% branch coverage (PRD §8.5).
export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/permissions.ts', 'src/workflow.ts'],
      thresholds: { branches: 100, functions: 100, lines: 100, statements: 100 },
    },
  },
});
