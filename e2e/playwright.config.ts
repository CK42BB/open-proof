// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end tests against a real server + built web client.
// Run: pnpm build && pnpm e2e
import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { product } from '@opensuite/brand';

const PORT = 18_081;
// Workers load this file again: reuse the main process's data directory (set below).
const dataDir =
  process.env.E2E_DATA_DIR ?? mkdtempSync(path.join(tmpdir(), `${product.code}-e2e-`));
const P = product.envPrefix;
// Specs read the mail outbox (SMTP_URL=outbox:) from here.
process.env.E2E_DATA_DIR = dataDir;

export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
  outputDir: 'test-results',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  // Everything runs in Chromium. The M3 frame-accuracy test runs again in Firefox and WebKit
  // against what the Chromium run created (PRD M3 exit criterion).
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testMatch: /media\.spec\.ts/,
      dependencies: ['chromium'],
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testMatch: /media\.spec\.ts/,
      dependencies: ['chromium'],
    },
  ],
  webServer: {
    command: 'node ../apps/server/dist/index.js',
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    stdout: process.env.E2E_DEBUG ? 'pipe' : 'ignore',
    env: {
      PORT: String(PORT),
      [`${P}DATA_DIR`]: dataDir,
      [`${P}PUBLIC_URL`]: `http://localhost:${PORT}`,
      [`${P}LOG_LEVEL`]: process.env.E2E_DEBUG ? 'info' : 'warn',
      NODE_ENV: 'test',
      SMTP_URL: 'outbox:',
      // Every spec shares one client address; the general limit isn't what these tests check.
      [`${P}RATE_LIMIT_PER_MINUTE`]: '6000',
    },
  },
});
