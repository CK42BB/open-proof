// SPDX-License-Identifier: AGPL-3.0-only
// M2 exit test in a real browser: a guest on a phone, with no account, opens the review link
// from their email, follows the first-visit tips, comments and approves within 60 seconds, and
// the decision record shows the version's SHA-256. Also: a new version reopens the review,
// Compare works, and a password-protected share link opens.
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeImage } from '../apps/server/src/test/fixtures';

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

test.describe.serial('review loop', () => {
  let owner: Page;
  let proofUrl = '';
  let proofId = '';

  test.beforeAll(async ({ browser }) => {
    writeFileSync(path.join(files, 'Tidewell banner.png'), await makeImage(1600, 1000, 'png'));
    writeFileSync(path.join(files, 'Tidewell banner v2.png'), await makeImage(1640, 1000, 'png'));
    const ctx = await browser.newContext();
    owner = await ctx.newPage();
    await owner.goto('/login');
    await owner.getByLabel('Email').fill('owner@harrow.test');
    await owner.getByLabel('Password').fill(PASSWORD);
    await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(owner.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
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
    const coach = guest.getByRole('dialog', { name: /Click anywhere on the design/ });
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
});
