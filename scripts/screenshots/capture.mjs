// SPDX-License-Identifier: AGPL-3.0-only
// Captures the documentation screenshots from a real server filled with the demo studio.
// Usage: pnpm build && pnpm screenshots   (writes docs/images/screenshots/*.png)
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';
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

/** A stored (uncompressed) .zip, enough for the import screenshot. */
function zip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt32LE(crc32(data) >>> 0, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    parts.push(head, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt32LE(crc32(data) >>> 0, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

async function shot(page, name) {
  await sleep(600); // let tiles, fonts and pdf.js settle
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`  ${name}.png`);
}

/** A stereo WAV tone that swells (original, generated here). */
function wav(seconds = 20, rate = 22050) {
  const n = seconds * rate;
  const data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const env = Math.abs(Math.sin((Math.PI * 3 * i) / n)) * (0.4 + 0.6 * Math.random());
    const v = Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * env * 20000);
    data.writeInt16LE(v, i * 4);
    data.writeInt16LE(Math.round(v * 0.7), i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Upload files to a project's root from the project page; wait until each shows a card. */
async function uploadTo(page, project, files) {
  await page.goto(base);
  await page.getByRole('link', { name: new RegExp(project) }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload files' }).first().click();
  await (await chooser).setFiles(files);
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

  // M4: the difference view lists what changed between v1 and v2.
  await page.getByRole('radio', { name: 'Difference' }).click();
  await page.getByRole('complementary', { name: 'Difference' }).waitFor();
  await page
    .getByText(/changed\.$/)
    .first()
    .waitFor({ timeout: 30_000 });
  await sleep(500);
  await shot(page, 'compare-difference');
  const proofUrl = page.url().replace(/\/compare.*$/, '');

  // M4: search across names, comments and PDF text, and the quick switcher.
  await page.goto(`${base}/search?q=headline`);
  await page.locator('mark').first().waitFor();
  await shot(page, 'search');
  await page.goto(`${base}/`);
  await page.getByRole('heading', { name: 'Projects', level: 1 }).waitFor();
  await page.keyboard.press('ControlOrMeta+k');
  const switcher = page.getByRole('dialog');
  await switcher.getByRole('combobox').fill('menu');
  await switcher.getByRole('option').first().waitFor();
  await sleep(400);
  await shot(page, 'switcher');
  await page.keyboard.press('Escape');
  await page.goto(proofUrl);
  await page.locator('.stage').waitFor();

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

  // Video and audio: a test-pattern clip whose frames carry their numbers, and a tone.
  const media = mkdtempSync(path.join(tmpdir(), `${product.code}-shots-media-`));
  const clip = path.join(media, 'Test pattern 29.97 fps.mp4');
  copyFileSync(path.join(ROOT, 'e2e/fixtures/media/df2997.mp4'), clip);
  const tone = path.join(media, 'Radio spot voiceover.wav');
  writeFileSync(tone, wav());
  await uploadTo(page, 'Tidewell', [clip, tone]);
  await page
    .getByRole('article')
    .filter({ hasText: 'Test pattern' })
    .locator('img')
    .waitFor({ timeout: 90_000 });
  await page.getByRole('link', { name: 'Test pattern 29.97 fps' }).first().click();
  await page.locator('.stage-video').waitFor({ state: 'attached' });
  await page.goto(`${page.url().split('?')[0]}?frame=420`);
  await page.locator('.stage-video').waitFor({ state: 'attached' });
  await sleep(800);
  await page.getByRole('button', { name: /^Rectangle/ }).click();
  const box = await page.locator('.stage').boundingBox();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.38);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.62, { steps: 6 });
  await page.mouse.up();
  await page.getByLabel('Comment', { exact: true }).fill('The colour bars jump on this frame');
  await page.locator('.composer-anchor').getByRole('button', { name: 'Post' }).click();
  await page.locator('.thread').filter({ hasText: 'colour bars' }).waitFor();
  const timeline = page.getByRole('slider', { name: 'Timeline' });
  await sleep(300); // posting moves focus to the new pin on the next frame
  await timeline.focus();
  await page.keyboard.press('End');
  for (let i = 0; i < 12; i++) await page.keyboard.press('PageDown');
  await page.keyboard.press('i');
  for (let i = 0; i < 4; i++) await page.keyboard.press('PageUp');
  await page.keyboard.press('o');
  await page.getByRole('button', { name: 'Comment on the range' }).click();
  await page.locator('#general-comment').fill('Hold the end card a little longer');
  await page.getByRole('button', { name: 'Post', exact: true }).last().click();
  await page.locator('.thread').filter({ hasText: 'end card' }).locator('.thread-head').click();
  await page.locator('.thread').filter({ hasText: 'colour bars' }).locator('.thread-head').click();
  await shot(page, 'video');

  await page.goto(base);
  await page.getByRole('link', { name: /Tidewell/ }).click();
  await page.getByRole('link', { name: 'Radio spot voiceover' }).first().click();
  const wave = page.getByRole('slider', { name: 'Waveform' });
  await wave.waitFor({ timeout: 60_000 });
  await wave.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('i');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('o');
  await page.getByRole('button', { name: 'Comment on the range' }).click();
  await page.locator('#general-comment').fill('Breath before this line; can we trim it?');
  await page.getByRole('button', { name: 'Post', exact: true }).last().click();
  await shot(page, 'audio');
  rmSync(media, { recursive: true, force: true });

  await page.goto(`${base}/admin/people`);
  await shot(page, 'admin');

  // Integrations: a bot for the build server and a webhook (nothing is sent while capturing).
  const csrf = { [product.csrfHeader]: '1' };
  const bot = await page.request.post(`${base}/api/v1/bots`, {
    headers: csrf,
    data: { name: 'Build server', description: 'Uploads each night’s banner builds' },
  });
  await page.request.post(`${base}/api/v1/bots/${(await bot.json()).user.id}/tokens`, {
    headers: csrf,
    data: { name: 'CI', scopes: ['proofs:write'], expiresInDays: 365 },
  });
  await page.request.post(`${base}/api/v1/webhooks`, {
    headers: csrf,
    data: {
      name: 'Traffic desk',
      url: 'https://traffic.harrowpine.example/hooks/proof',
      events: ['proof.approved', 'decision.created', 'version.created'],
      projectId: null,
    },
  });
  await page.goto(`${base}/admin/integrations`);
  await page.getByText('Traffic desk', { exact: true }).waitFor();
  await shot(page, 'integrations');

  // Import: the preview of a .zip export, before anything is created.
  const sharp = createRequire(path.join(ROOT, 'apps/server/package.json'))('sharp');
  const img = (color) =>
    sharp({ create: { width: 800, height: 600, channels: 3, background: color } })
      .png()
      .toBuffer();
  const [a, b, c, d] = await Promise.all(['#c8553d', '#2f6690', '#f2a541', '#3a7d44'].map(img));
  const up = await page.request.post(
    `${base}/api/v1/imports/archive?name=Studio%20archive%202025`,
    {
      headers: { ...csrf, 'content-type': 'application/zip' },
      data: zip([
        { name: 'Northfield Library/Posters/reading-week_v1.png', data: a },
        { name: 'Northfield Library/Posters/reading-week_v2.png', data: b },
        { name: 'Northfield Library/Posters/reading-week_v3.png', data: c },
        { name: 'Northfield Library/members-card.png', data: d },
        { name: 'Coastline Ferries/timetable-r1.png', data: b },
        { name: 'Coastline Ferries/timetable-r2.png', data: c },
        { name: 'Coastline Ferries/notes.txt', data: Buffer.from('call the printer') },
      ]),
    },
  );
  const importId = (await up.json()).id;
  await page.goto(`${base}/admin/import/${importId}`);
  await page.getByRole('heading', { name: 'Preview' }).waitFor();
  await page.locator('details').filter({ hasText: 'reading-week' }).locator('summary').click();
  await shot(page, 'import');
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
