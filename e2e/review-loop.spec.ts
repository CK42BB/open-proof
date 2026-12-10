// SPDX-License-Identifier: AGPL-3.0-only
// M2 exit test in a real browser: a guest on a phone, with no account, opens the review link
// from their email, follows the first-visit tips, comments and approves within 60 seconds, and
// the decision record shows the version's SHA-256. Also: a new version reopens the review,
// Compare works, and a password-protected share link opens. M4 Compare (PRD X-3, X-4): the
// difference view finds the one area that changed between two image versions, lists it and
// zooms to it; text changes find the word that changed between two PDF versions and the page
// that was added. (One spec, one sign-in: sign-ins are rate limited per address.)
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeImage, makeImageWithBlock, makePdf } from '../apps/server/src/test/fixtures';

const PASSWORD = 'e2e-test-password';
const files = mkdtempSync(path.join(tmpdir(), 'oproof-e2e-loop-'));
const shots = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
};

function mailTo(to: string) {
  const file = path.join(process.env.E2E_DATA_DIR!, 'outbox.jsonl');
  if (!existsSync(file)) return null;
  return (
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { to: string; subject: string; text: string })
      .filter((m) => m.to === to)
      .at(-1) ?? null
  );
}

let compareProject = '';

/**
 * The server allows 600 requests a minute from one address, and every spec shares one address.
 * After the request-heavy compare checks, wait for a fresh window so the next spec doesn't
 * inherit an almost-spent one.
 */
async function freshRateWindow(page: Page) {
  const r = await page.request.get('/healthz');
  const remaining = Number(r.headers()['x-ratelimit-remaining'] ?? 600);
  const reset = Number(r.headers()['x-ratelimit-reset'] ?? 0);
  if (remaining < 400) await page.waitForTimeout((reset + 1) * 1000);
}

/** Upload a file as a new proof, then a second file as its version 2; returns the proof URL. */
async function twoVersions(page: Page, first: string, second: string, name: string) {
  await page.goto(compareProject);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload files' }).first().click();
  await (await chooser).setFiles(path.join(files, first));
  const card = page.getByRole('article').filter({ hasText: name });
  await expect(card.locator('img')).toBeVisible({ timeout: 60_000 });
  await card.getByRole('link', { name }).first().click();
  await expect(page.locator('.stage')).toBeVisible();
  const again = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'New version' }).click();
  await (await again).setFiles(path.join(files, second));
  await page.getByRole('button', { name: 'Upload version' }).click();
  await expect(page.getByRole('link', { name: 'Compare' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('link', { name: 'Compare' }).click();
  await expect(page).toHaveURL(/\/compare\?/);
}

test.describe.serial('review loop', () => {
  let owner: Page;
  let proofUrl = '';
  let proofId = '';

  test.beforeAll(async ({ browser }) => {
    writeFileSync(path.join(files, 'Tidewell banner.png'), await makeImage(1600, 1000, 'png'));
    writeFileSync(path.join(files, 'Tidewell banner v2.png'), await makeImage(1640, 1000, 'png'));
    writeFileSync(path.join(files, 'Poster.png'), await makeImage(800, 600, 'png'));
    writeFileSync(path.join(files, 'Menu board.png'), await makeImage(900, 600, 'png'));
    // Version 2 has a dark block in the bottom right: 100 × 80 px, about 2% of the image.
    writeFileSync(
      path.join(files, 'Poster v2.png'),
      await makeImageWithBlock(800, 600, { x: 600, y: 400, w: 100, h: 80 }),
    );
    writeFileSync(path.join(files, 'Flyer.pdf'), makePdf([{ text: 'Spring sale starts Monday' }]));
    writeFileSync(
      path.join(files, 'Flyer v2.pdf'),
      makePdf([{ text: 'Summer sale starts Monday' }, { text: 'Opening hours' }]),
    );
    const ctx = await browser.newContext();
    owner = await ctx.newPage();
    await owner.goto('/login');
    await owner.getByLabel('Email').fill('owner@harrow.test');
    await owner.getByLabel('Password').fill(PASSWORD);
    await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  });

  test.afterAll(async () => {
    test.setTimeout(90_000);
    await freshRateWindow(owner);
  });

  test('a producer sends a proof for review to a client by email', async () => {
    await owner.getByRole('button', { name: 'New project' }).first().click();
    await owner.getByLabel('Name').fill('Tidewell launch');
    await owner.getByRole('button', { name: 'Create project' }).click();
    const chooser = owner.waitForEvent('filechooser');
    await owner.getByRole('button', { name: 'Upload files' }).first().click();
    await (await chooser).setFiles(path.join(files, 'Tidewell banner.png'));
    const card = owner.getByRole('article').filter({ hasText: 'Tidewell banner' });
    await expect(card.locator('img')).toBeVisible({ timeout: 60_000 });
    proofUrl = (await card
      .getByRole('link', { name: 'Tidewell banner' })
      .first()
      .getAttribute('href'))!;
    proofId = proofUrl.split('/').pop()!;

    await owner.goto(proofUrl);
    await expect(owner.locator('.stage')).toBeVisible();
    await owner.getByRole('button', { name: 'Review', exact: true }).click();
    await owner.getByRole('button', { name: 'Send for review' }).click();
    const dialog = owner.getByRole('dialog', { name: 'Send for review' });
    await dialog.getByLabel('Reviewers', { exact: true }).fill('cleo@client.test');
    await dialog.getByLabel('Reviewers', { exact: true }).press('Enter');
    await expect(dialog.getByRole('list', { name: 'Chosen reviewers' })).toContainText(
      'cleo@client.test',
    );
    await dialog.getByLabel('Message (optional)').fill('New headline, please check the cup color.');
    await shot(owner, '20-send-for-review');
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(owner.getByRole('complementary', { name: 'Review' })).toContainText('In review');
    await expect(owner.getByRole('complementary', { name: 'Review' })).toContainText('cleo');
    await expect
      .poll(() => mailTo('cleo@client.test')?.subject ?? '')
      .toMatch(/asked you to review/);
  });

  test('the guest comments and approves on a phone within 60 seconds', async ({ browser }) => {
    const link = /(http\S+\/r\/\S+#k=[\w-]+)/.exec(mailTo('cleo@client.test')!.text)![1]!;
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const guest = await ctx.newPage();
    const started = Date.now();
    await guest.goto(link);
    // No landing page: the proof opens directly, and the code is gone from the address bar.
    await expect(guest.locator('.stage')).toBeVisible();
    expect(guest.url()).not.toContain('#k=');
    // First-visit tips, anchored to the real controls.
    const coach = guest.getByRole('dialog', { name: /anywhere on the design/ });
    await expect(coach).toBeVisible();
    await shot(guest, '21-guest-coach');
    await coach.getByRole('button', { name: 'Next' }).click();
    await guest.getByRole('button', { name: 'Next' }).click();
    await guest.getByRole('button', { name: 'Got it' }).click();

    const box = (await guest.locator('.stage').boundingBox())!;
    await guest.locator('.stage').tap({ position: { x: box.width / 2, y: box.height / 3 } });
    await guest.getByLabel('Comment', { exact: true }).fill('Make the cup a warmer brown');
    // Guests only post comments everyone can see: there's no internal option.
    await expect(guest.getByRole('group', { name: 'Who can see this' })).toHaveCount(0);
    await guest.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(guest.getByRole('button', { name: /Comment 1/ })).toBeVisible();

    const bar = guest.getByRole('region', { name: 'Your decision on v1' });
    await bar.getByRole('button', { name: 'Approved', exact: true }).click();
    const guard = guest.getByRole('dialog', { name: 'There is 1 open comment on this version.' });
    await expect(guard).toBeVisible();
    await shot(guest, '22-guest-guard');
    await guard.getByRole('button', { name: 'Approve anyway' }).click();
    await expect(guest.getByText('You decided: Approved on v1')).toBeVisible();
    await shot(guest, '23-guest-decided');
    expect(Date.now() - started).toBeLessThan(60_000);

    // The internal team sees the decision and the comment live.
    await expect(owner.getByRole('complementary', { name: 'Review' })).toContainText('Approved');
    await ctx.close();
  });

  test('the decision record shows the version hash', async () => {
    const proof = await (await owner.request.get(`/api/v1/proofs/${proofId}`)).json();
    const sha: string = proof.currentVersion.sha256;
    expect(proof.status).toBe('approved');
    await owner.reload();
    await owner.getByRole('button', { name: 'Review', exact: true }).click();
    const record = owner.locator('.decision-record');
    await expect(record).toContainText('cleo');
    await expect(record.locator('code.hash')).toHaveAttribute('title', sha);
    await expect(record).toContainText(sha.slice(0, 16));
    await shot(owner, '24-decision-record');
  });

  test('a new version reopens the review, and Compare shows both', async () => {
    const chooser = owner.waitForEvent('filechooser');
    await owner.getByRole('button', { name: 'New version' }).click();
    await (await chooser).setFiles(path.join(files, 'Tidewell banner v2.png'));
    await owner.getByLabel('What changed (optional)').fill('Warmer cup, bigger headline');
    await owner.getByRole('button', { name: 'Upload version' }).click();
    await expect(owner.getByRole('complementary', { name: 'Review' })).toContainText('In review', {
      timeout: 30_000,
    });
    // v2 is ready: the uploader chooses what happens to the open comment from v1.
    const sheet = owner.getByRole('dialog', { name: 'Open comments from v1' });
    await expect(sheet).toBeVisible({ timeout: 30_000 });
    await sheet.getByRole('button', { name: 'Apply' }).click();
    await expect(owner.locator('.stage')).toBeVisible();
    await expect(owner.getByRole('link', { name: 'Compare' })).toBeVisible();
    await owner.getByRole('link', { name: 'Compare' }).click();
    await expect(owner).toHaveURL(/\/compare\?/);
    await expect(owner.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    for (const mode of ['Overlay', 'Swipe', 'Side by side']) {
      const radio = owner.getByRole('radio', { name: mode });
      await radio.click();
      await expect(radio).toBeChecked();
    }
    await shot(owner, '25-compare');
  });

  test('a password-protected share link opens for an anonymous visitor', async ({ browser }) => {
    const r = await owner.request.post('/api/v1/share-links', {
      headers: { 'X-Suite-CSRF': '1' },
      data: { targetType: 'proof', targetId: proofId, password: 'tidewell', label: 'Client team' },
    });
    expect(r.ok()).toBe(true);
    const url: string = (await r.json()).url;
    const ctx = await browser.newContext();
    const visitor = await ctx.newPage();
    await visitor.goto(url);
    await visitor.getByLabel('Password').fill('wrong-one');
    await visitor.getByRole('button', { name: 'Open' }).click();
    await expect(visitor.getByRole('alert')).toContainText('password');
    await visitor.getByLabel('Password').fill('tidewell');
    await visitor.getByRole('button', { name: 'Open' }).click();
    await expect(visitor.locator('.stage')).toBeVisible();
    await expect(visitor.getByText('Viewing a shared link')).toBeVisible();
    await ctx.close();
  });

  test('a project for the compare checks', async () => {
    await owner.goto('/');
    await owner.getByRole('button', { name: 'New project' }).first().click();
    await owner.getByLabel('Name').fill('Compare checks');
    await owner.getByRole('button', { name: 'Create project' }).click();
    await expect(owner.getByRole('heading', { name: 'Compare checks' })).toBeVisible();
    compareProject = owner.url();
  });

  test('the difference view summarizes, lists and zooms to the changed area', async () => {
    await twoVersions(owner, 'Poster.png', 'Poster v2.png', 'Poster');
    const mode = owner.getByRole('radio', { name: 'Difference' });
    await mode.click();
    await expect(mode).toBeChecked();
    await expect(owner).toHaveURL(/mode=difference/);

    const panel = owner.getByRole('complementary', { name: 'Difference' });
    await expect(panel.getByRole('status').filter({ hasText: 'changed' })).toHaveText(
      /^About [1-3]% of the image changed\.$/,
      { timeout: 30_000 },
    );
    const areas = panel.getByRole('list', { name: /Changed areas/ }).getByRole('button');
    await expect(areas).toHaveCount(1);
    await expect(areas.first()).toHaveText(/^Area 1: bottom right, about \d+% of the image$/);
    await shot(owner, '26-compare-difference');

    // The list is the keyboard way in: choosing an area zooms to it.
    const before = await owner.locator('.zoom-pct').textContent();
    await areas.first().focus();
    await owner.keyboard.press('Enter');
    await expect(areas.first()).toHaveAttribute('aria-current', 'true');
    await expect(owner.locator('.zoom-pct')).not.toHaveText(before ?? '');

    // At the lowest sensitivity, nothing counts as a change.
    await panel.getByRole('slider', { name: 'Sensitivity' }).fill('0');
    await expect(panel.getByRole('status').filter({ hasText: 'changes' })).toHaveText(
      'No visible changes at this sensitivity.',
    );
    await expect(panel.getByRole('list', { name: /Changed areas/ })).toHaveCount(0);
  });

  test('text changes list the changed word and the added page', async () => {
    await twoVersions(owner, 'Flyer.pdf', 'Flyer v2.pdf', 'Flyer');
    const mode = owner.getByRole('radio', { name: 'Text changes' });
    await mode.click();
    await expect(mode).toBeChecked();

    const panel = owner.getByRole('complementary', { name: 'Text changes' });
    await expect(panel.getByRole('status').filter({ hasText: 'text change' })).toHaveText(
      '2 text changes on 2 pages.',
      { timeout: 30_000 },
    );
    const list = panel.getByRole('list', { name: 'Text changes' });
    const word = list.getByRole('button', { name: 'Page 1: “Spring” changed to “Summer”' });
    await expect(word).toBeVisible();
    await expect(word).toContainText('Spring');
    await expect(word).toContainText('Summer');
    await expect(list.getByRole('button', { name: 'Page 2 is new in version 2' })).toBeVisible();

    // The words are marked on both versions: struck through on v1, underlined on v2.
    await word.click();
    await expect(word).toHaveAttribute('aria-current', 'true');
    await expect(owner.locator('.text-mark.removed')).toHaveCount(1);
    await expect(owner.locator('.text-mark.added')).toHaveCount(1);
    await expect(owner.locator('.text-mark.on')).toHaveCount(2);
    await shot(owner, '27-compare-text');

    // Jumping to the added page moves the pager.
    await list.getByRole('button', { name: 'Page 2 is new in version 2' }).click();
    await expect(owner.getByText('Page 2 of 2')).toBeVisible();
  });

  test('both modes fit a phone screen', async () => {
    await owner.setViewportSize({ width: 360, height: 740 });
    await expect(owner.getByRole('complementary', { name: 'Text changes' })).toBeVisible();
    const width = await owner.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(360);
    await shot(owner, '28-compare-text-phone');
    await owner.getByRole('radio', { name: 'Difference' }).click();
    await expect(owner.getByRole('complementary', { name: 'Difference' })).toBeVisible();
    await expect(owner.getByText(/of the page changed\.$/)).toBeVisible();
    await shot(owner, '29-compare-difference-phone');
    expect(await owner.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
  });

  test('M4: a two-stage review, a decision recorded by phone, a lock and a certificate', async () => {
    await owner.setViewportSize({ width: 1280, height: 860 });
    await owner.goto(compareProject);
    const chooser = owner.waitForEvent('filechooser');
    await owner.getByRole('button', { name: 'Upload files' }).first().click();
    await (await chooser).setFiles(path.join(files, 'Menu board.png'));
    const card = owner.getByRole('article').filter({ hasText: 'Menu board' });
    await expect(card.locator('img')).toBeVisible({ timeout: 60_000 });
    // The finished upload's tray would cover the bottom of the review panel.
    await owner.getByRole('button', { name: 'Clear finished' }).click();
    await card.getByRole('link', { name: 'Menu board' }).first().click();
    await expect(owner.locator('.stage')).toBeVisible();
    await owner.getByRole('button', { name: 'Review', exact: true }).click();
    await owner.getByRole('button', { name: 'Send for review' }).click();

    const dialog = owner.getByRole('dialog', { name: 'Send for review' });
    await dialog.getByRole('button', { name: 'Add a stage' }).click();
    const first = dialog.getByRole('group', { name: /Stage 1/ });
    const second = dialog.getByRole('group', { name: /Stage 2/ });
    await expect(first.getByLabel('Stage name')).toHaveValue('Internal');
    await expect(second.getByLabel('Stage name')).toHaveValue('Client');
    await first.getByLabel('Reviewers in “Internal”').fill('ida@agency.test');
    await first.getByLabel('Reviewers in “Internal”').press('Enter');
    await second.getByLabel('Reviewers in “Client”').fill('nora@client.test');
    await second.getByLabel('Reviewers in “Client”').press('Enter');
    await second.getByLabel('Start when the stage before is approved').uncheck();
    await second.getByLabel('Lock the proof once it’s approved').check();
    await shot(owner, '30-review-stages');
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();

    const panel = owner.getByRole('complementary', { name: 'Review' });
    const stages = panel.locator('.stage-timeline');
    await expect(stages.locator('li').nth(0)).toContainText('In progress');
    await expect(stages.locator('li').nth(1)).toContainText('Not started');
    await expect(stages.locator('li').nth(1)).toContainText('starts when you say');

    // Ida approved by phone: record it for her.
    await panel.getByRole('button', { name: /Record a decision for ida/ }).click();
    let rec = owner.getByRole('dialog', { name: /Record a decision for ida/ });
    await rec.getByLabel('Approved', { exact: true }).check();
    await rec.getByLabel('How did they tell you?').fill('Phone call at 10:15');
    await rec.getByRole('button', { name: 'Record decision' }).click();
    await expect(stages.locator('li').nth(0)).toContainText('Finished: Approved');

    // The client stage waits for the producer.
    await panel.getByRole('button', { name: 'Start “Client”' }).click();
    await expect(stages.locator('li').nth(1)).toContainText('In progress');
    await expect
      .poll(() => mailTo('nora@client.test')?.subject ?? '')
      .toMatch(/asked you to review/);

    await panel.getByRole('button', { name: /Record a decision for nora/ }).click();
    rec = owner.getByRole('dialog', { name: /Record a decision for nora/ });
    await rec.getByLabel('Approved', { exact: true }).check();
    await rec.getByLabel('How did they tell you?').fill('Email on Tuesday');
    await rec.getByRole('button', { name: 'Record decision' }).click();
    await expect(panel).toContainText('Locked');
    await expect(panel.locator('.decision-record')).toContainText(
      /Recorded by .+ on behalf of nora.*: Email on Tuesday/,
    );

    // A certificate downloads as a PDF and can be checked against the live record.
    const download = owner.waitForEvent('download');
    await panel.getByRole('button', { name: 'Make certificate' }).click();
    expect((await download).suggestedFilename()).toMatch(/^certificate-.+\.pdf$/);
    await expect(panel.locator('.cert-list')).toContainText('All versions');
    await expect(panel.locator('.cert-list').getByRole('link', { name: 'Check' })).toHaveAttribute(
      'href',
      /^\/verify\//,
    );

    // The timeline tells the story.
    await panel.getByText('Activity', { exact: true }).click();
    const activity = panel.locator('.activity-list');
    await expect(activity).toContainText('recorded Approved for nora');
    await expect(activity).toContainText('“Client” started');
    await expect(activity).toContainText('locked it on approval');
    await shot(owner, '31-review-stages-panel');
  });
});
