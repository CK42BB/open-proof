// SPDX-License-Identifier: AGPL-3.0-only
// Captures the documentation screenshots from a real server filled with the demo studio.
// Usage: pnpm build && pnpm screenshots   (writes docs/images/screenshots/*.png)
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { product } from '@opensuite/brand';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const OUT = path.join(ROOT, 'docs/images/screenshots');
const PASSWORD = 'demo-password-123';
const SERVER = path.join(ROOT, 'apps/server/dist/index.js');
const CLI = path.join(ROOT, 'apps/server/dist/cli.js');
const PORT = 18_181;
const P = product.envPrefix;
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const dir = mkdtempSync(path.join(tmpdir(), `${product.code}-shots-`));
  const env = {
    ...process.env,
    [`${P}DATA_DIR`]: dir,
    PORT: String(PORT),
    [`${P}PUBLIC_URL`]: `http://localhost:${PORT}`,
    [`${P}LOG_LEVEL`]: 'warn',
    // Mail goes to <data>/outbox.jsonl, so a guest can arrive the way they would by email.
    SMTP_URL: 'outbox:',
  };
  execFileSync('node', [CLI, 'seed-demo', '--password', PASSWORD], { env, stdio: 'inherit' });
  const proc = spawn('node', [SERVER], { env, stdio: 'inherit' });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  return { dir, stop: () => (proc.kill(), rmSync(dir, { recursive: true, force: true })) };
}

const { dir: dataDir, stop } = await startServer();
const browser = await chromium.launch();
const base = `http://localhost:${PORT}`;

async function signIn({ theme = 'light', viewport = { width: 1440, height: 900 } } = {}) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    colorScheme: theme,
    hasTouch: viewport.width < 600,
  });
  const page = await ctx.newPage();
  await page.goto(`${base}/login`);
  await page.getByLabel('Email').fill('demo@harrowpine.example');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor();
  return page;
}

async function shot(page, name) {
  await sleep(600); // let tiles, fonts and pdf.js settle
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`  ${name}.png`);
}

/** Open a proof from its project by name; optionally pick a version and a comment. */
async function openProof(page, project, folder, proof) {
  await page.goto(base);
  await page.getByRole('link', { name: new RegExp(project) }).click();
  if (folder) await page.getByRole('link', { name: new RegExp(`^${folder}`) }).click();
  await page.getByRole('link', { name: proof, exact: true }).first().click();
  await page.locator('.stage').waitFor();
}

try {
  const page = await signIn();
  await shot(page, 'projects');

  await page.getByRole('link', { name: /Tidewell/ }).click();
  await page.getByRole('link', { name: /^Print/ }).click();
  await page.locator('.proof-card img').first().waitFor();
  await shot(page, 'project');

  // v1 of the poster: every kind of mark, with the headline thread open.
  await openProof(page, 'Tidewell', 'Print', 'Spring launch poster');
  await page.getByRole('combobox', { name: 'Version', exact: true }).selectOption({ index: 1 });
  await page.getByRole('button', { name: /^Comment 1, open/ }).waitFor();
  await page.getByRole('button', { name: /^Comment 1, open/ }).click();
  await shot(page, 'viewer');

  // v2: open comments carried forward, ghosted until confirmed.
  await page.getByRole('combobox', { name: 'Version', exact: true }).selectOption({ index: 0 });
  await page
    .getByRole('button', { name: /carried from the previous version/ })
    .first()
    .waitFor();
  await page
    .getByRole('button', { name: /carried from the previous version/ })
    .first()
    .click();
  await shot(page, 'versions');

  // Deep Zoom: close in on the headline.
  await page.keyboard.press('Escape');
  await page.locator('.stage').focus();
  for (let i = 0; i < 7; i++) await page.keyboard.press('+');
  // Selecting the headline comment pans the zoomed view to its pin.
  await page.locator('.thread-head', { hasText: 'headline feels too quiet' }).click();
  await page.locator('.minimap').waitFor();
  await shot(page, 'zoom');

  // PDF: the catalogue, page 4, with the price comment.
  await openProof(page, 'Northvane', null, 'Northvane catalogue');
  await page.getByRole('button', { name: /Lumen E price/ }).click();
  await page.getByRole('button', { name: /^Comment 1, open/ }).waitFor();
  await shot(page, 'pdf');

  // Keyboard-only placement.
  await openProof(page, 'Tidewell', 'Social', 'Cold brew square');
  await page.locator('.stage').focus();
  await page.keyboard.press('Enter');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('ArrowDown');
  await shot(page, 'keyboard');

  // The review panel on the poster: who's deciding, and the decision record with hashes.
  await openProof(page, 'Tidewell', 'Print', 'Spring launch poster');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.locator('.decision-record .record').first().waitFor();
  await shot(page, 'review');

  // Compare v1 and v2 with the swipe divider.
  await page.getByRole('link', { name: 'Compare' }).click();
  await page.locator('label', { hasText: 'Swipe' }).click();
  await page.locator('canvas').first().waitFor();
  await shot(page, 'compare');

  // A guest on a phone: invite someone and follow the link from their email.
  const proofId = new URL(page.url()).pathname.split('/')[2];
  const r = await page.request.post(`${base}/api/v1/proofs/${proofId}/participants`, {
    headers: { [product.csrfHeader]: '1' },
    data: { reviewers: [{ email: 'kai@tidewell.example', name: 'Kai Brennan' }] },
  });
  if (!r.ok()) throw new Error(`invite failed: ${r.status()}`);
  await sleep(500);
  const mail = readFileSync(path.join(dataDir, 'outbox.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === 'kai@tidewell.example')
    .at(-1);
  const link = /(http\S+#k=[\w-]+)/.exec(mail.text)[1];
  const guestCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const guest = await guestCtx.newPage();
  await guest.goto(link);
  await guest.locator('.stage').waitFor();
  await guest.getByRole('dialog', { name: /anywhere on the design/ }).waitFor();
  await shot(guest, 'guest-tips');
  await guest.getByRole('button', { name: 'Skip' }).click();
  await shot(guest, 'guest');
  await guestCtx.close();

  await page.goto(`${base}/admin/people`);
  await shot(page, 'admin');
  await page.context().close();

  const dark = await signIn({ theme: 'dark' });
  await dark.goto(`${base}/settings`);
  await openProof(dark, 'Tidewell', 'Social', 'Cold brew square');
  await dark.getByLabel('Background').selectOption('dark-gray');
  await dark.getByRole('button', { name: /^Comment 1, open/ }).click();
  await shot(dark, 'dark');
  await dark.context().close();

  const mobile = await signIn({ viewport: { width: 390, height: 844 } });
  await openProof(mobile, 'Tidewell', 'Print', 'Spring launch poster');
  await mobile.getByRole('button', { name: /open$/ }).click();
  await shot(mobile, 'mobile');
  await mobile.context().close();
} finally {
  await browser.close();
  stop();
}
