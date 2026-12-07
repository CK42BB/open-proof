// SPDX-License-Identifier: AGPL-3.0-only
// M3 exit test: comments on frames 0, 1 and 1,799 of a 29.97 fps drop-frame clip and a 23.976
// clip land on the identical frame in Chromium, Firefox and WebKit. The fixtures carry each
// frame's number as a barcode (scripts/media-fixtures.sh), so the test reads the frame that's
// actually on screen from its pixels, not from the player's own counter.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-test-password';
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'media');
const CLIPS = [
  { file: 'df2997.mp4', name: 'df2997', tc1799: '00:00:59;29', tc1800: '00:01:00;02' },
  { file: 'f23976.webm', name: 'f23976', tc1799: '00:01:14:23', tc1800: '00:01:15:00' },
] as const;
const FRAMES = [0, 1, 1799];
/** An 8-second stereo WAV: a tone that swells, so the waveform has a shape. */
function wav(seconds = 8, rate = 22050) {
  const n = seconds * rate;
  const data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const env = Math.sin((Math.PI * i) / n);
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * env * 20000);
    data.writeInt16LE(v, i * 4);
    data.writeInt16LE(Math.round(v / 2), i * 4 + 2);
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
const audioDir = mkdtempSync(path.join(tmpdir(), 'oproof-e2e-audio-'));
const AUDIO = path.join(audioDir, 'Voiceover.wav');
writeFileSync(AUDIO, wav());

/** Proof URLs, shared with the other browsers' runs through the project title. */
const PROJECT = 'Harbour film';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

/** The frame on screen, read from the barcode in the video's top strip. */
async function presentedFrame(page: Page) {
  return page.locator('.stage-video').evaluate(async (v: HTMLVideoElement) => {
    // Wait for a presented frame after any pending seek.
    await new Promise<void>((r) => {
      if (!v.seeking) return r();
      v.addEventListener('seeked', () => r(), { once: true });
    });
    await new Promise<void>((r) =>
      'requestVideoFrameCallback' in v
        ? (v.requestVideoFrameCallback(() => r()), setTimeout(r, 300))
        : setTimeout(r, 300),
    );
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(v, 0, 0, 640, 360);
    let n = 0;
    for (let bit = 0; bit < 16; bit++) {
      const d = ctx.getImageData(bit * 40 + 20, 20, 1, 1).data;
      if ((d[0]! + d[1]! + d[2]!) / 3 > 128) n |= 1 << bit;
    }
    return n;
  });
}

async function openProof(page: Page, name: string) {
  await page.goto('/');
  await page
    .getByRole('link', { name: new RegExp(PROJECT) })
    .first()
    .click();
  await page.getByRole('link', { name }).first().click();
  await expect(page.locator('.stage-video')).toBeAttached({ timeout: 30_000 });
  await expect(page.getByRole('slider', { name: 'Timeline' })).toBeVisible();
}

const shownFrame = async (page: Page) =>
  Number(
    /(\d+)/.exec((await page.locator('.time-display').getAttribute('title')) ?? '')?.[1] ?? -1,
  );

test.describe.serial('video review', () => {
  // One sign-in per browser (sign-in is rate limited per address).
  let page: Page;
  // Chromium signs in and saves the session; Firefox and WebKit run afterwards and reuse it.
  const session = path.join(process.env.E2E_DATA_DIR ?? '.', 'media-session.json');
  test.beforeAll(async ({ browser, browserName }) => {
    if (browserName === 'chromium') {
      page = await (await browser.newContext()).newPage();
      await signIn(page, 'owner@harrow.test');
      await page.context().storageState({ path: session });
    } else {
      page = await (await browser.newContext({ storageState: session })).newPage();
    }
  });
  test.afterAll(async () => {
    await page?.context().close();
  });

  test('uploads video; the uploader’s browser prepares it', async ({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Set up once, in Chromium');
    await page.goto('/');
    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByLabel('Name').fill(PROJECT);
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { name: PROJECT })).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload files' }).first().click();
    await (await chooser).setFiles([...CLIPS.map((c) => path.join(FIXTURES, c.file)), AUDIO]);
    for (const c of CLIPS) {
      const card = page.getByRole('article').filter({ hasText: c.name });
      // The poster appears once this browser has prepared the previews.
      await expect(card.locator('img')).toBeVisible({ timeout: 90_000 });
    }
  });

  test('audio: a waveform, a range, and a comment on it', async ({ browserName }) => {
    test.skip(browserName !== 'chromium', 'Once is enough');
    await page.goto('/');
    await page
      .getByRole('link', { name: new RegExp(PROJECT) })
      .first()
      .click();
    await page.getByRole('link', { name: 'Voiceover' }).first().click();
    const wave = page.getByRole('slider', { name: 'Waveform' });
    await expect(wave).toBeVisible({ timeout: 60_000 });
    // Peaks drawn: the canvas isn't blank in the middle.
    await expect
      .poll(() =>
        page.locator('.waveform-canvas').evaluate((c: HTMLCanvasElement) => {
          const d = c.getContext('2d')!.getImageData(c.width / 2, 0, 1, c.height).data;
          let ink = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) ink++;
          return ink;
        }),
      )
      .toBeGreaterThan(20);
    // Keyboard: 1 s in, mark in; 2 s more, mark out.
    await wave.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('o');
    await expect(page.locator('.timeline-range')).toBeVisible();
    await page.getByRole('button', { name: 'Comment on the range' }).click();
    await expect(page.locator('#general-comment')).toBeFocused();
    await page.locator('#general-comment').fill('Breath before this line');
    await page.getByRole('button', { name: 'Post' }).click();
    const th = page.locator('.thread').filter({ hasText: 'Breath before this line' });
    await expect(th).toContainText('0:01.000 to 0:03.000');
    await expect(page.locator('.timeline-mark.range')).toHaveCount(1);
  });

  for (const clip of CLIPS)
    test(`comments on frames 0, 1 and 1,799 (${clip.name})`, async ({ browserName }) => {
      test.setTimeout(120_000);
      await openProof(page, clip.name);
      const info = await page.locator('.stage-video').evaluate((v: HTMLVideoElement) => ({
        w: v.videoWidth,
      }));
      expect(info.w).toBe(640);

      if (browserName === 'chromium') {
        // Comment on each frame, reached through a link to the moment.
        for (const f of FRAMES) {
          await page.goto(`${page.url().split('?')[0]}?frame=${f}`);
          await expect(page.locator('.stage-video')).toBeAttached();
          await expect.poll(() => shownFrame(page), { timeout: 15_000 }).toBe(f);
          expect(await presentedFrame(page)).toBe(f);
          const general = page.locator('#general-comment');
          await general.fill(`Frame ${f}`);
          await page.getByRole('button', { name: 'Post' }).click();
          await expect(
            page.locator('.thread').filter({ hasText: new RegExp(`Frame ${f}(?!\\d)`) }),
          ).toBeVisible();
        }
        // Drop-frame timecode.
        if (clip.name === 'df2997') {
          await page.goto(`${page.url().split('?')[0]}?frame=1800`);
          await expect.poll(() => shownFrame(page)).toBe(1800);
          await expect(page.locator('.time-display')).toContainText(clip.tc1800);
        }
      }

      // Every browser: open each comment from the list; the same frame is on screen.
      for (const f of FRAMES) {
        await page
          .locator('.thread-head')
          .filter({ hasText: new RegExp(`Frame ${f}(?!\\d)`) })
          .click();
        await expect.poll(() => shownFrame(page), { timeout: 15_000 }).toBe(f);
        expect(await presentedFrame(page)).toBe(f);
        if (f === 1799) await expect(page.locator('.time-display')).toContainText(clip.tc1799);
      }

      if (browserName === 'chromium' && clip.name === 'df2997') {
        // A shape belongs to its frame: drawn on frame 300, shown only there.
        await page.goto(`${page.url().split('?')[0]}?frame=300`);
        await expect.poll(() => shownFrame(page), { timeout: 15_000 }).toBe(300);
        await page.getByRole('button', { name: /^Rectangle/ }).click();
        const box = (await page.locator('.stage').boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 6 });
        await page.mouse.up();
        await page.getByLabel('Comment', { exact: true }).fill('Bars jump here');
        await page.locator('.composer-anchor').getByRole('button', { name: 'Post' }).click();
        const th = page.locator('.thread').filter({ hasText: 'Bars jump here' });
        await expect(th).toContainText('00:00:10;00');
        await expect(page.getByRole('button', { name: /^Comment 4, open/ })).toBeVisible();
        await page.getByRole('slider', { name: 'Timeline' }).focus();
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => shownFrame(page)).toBe(301);
        await expect(page.getByRole('button', { name: /^Comment 4, open/ })).toHaveCount(0);
      }

      // Frame steps and the keyboard.
      await page
        .locator('.thread-head')
        .filter({ hasText: /Frame 1(?!\d)/ })
        .click();
      await expect.poll(() => shownFrame(page)).toBe(1);
      await page.getByRole('slider', { name: 'Timeline' }).focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => shownFrame(page)).toBe(2);
      expect(await presentedFrame(page)).toBe(2);
      await page.keyboard.press('Shift+ArrowRight');
      await expect.poll(() => shownFrame(page)).toBe(12);
      expect(await presentedFrame(page)).toBe(12);
      await page.keyboard.press('End');
      await expect.poll(() => shownFrame(page)).toBe(1809);
      await page.keyboard.press('PageDown');
      await page.keyboard.press('PageDown');
      // Page Down moves back a second: 30 frames at 29.97, 24 at 23.976.
      await expect.poll(() => shownFrame(page)).toBe(1809 - 2 * (clip.name === 'df2997' ? 30 : 24));
      await page.keyboard.press('Home');
      await expect.poll(() => shownFrame(page)).toBe(0);
    });
});
