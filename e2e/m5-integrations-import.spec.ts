// SPDX-License-Identifier: AGPL-3.0-only
// M5 in a real browser: create an API token (shown once) and use it; import a .zip through
// Administration → Import (preview, run, report), open the imported proof, then undo the import.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { product } from '@opensuite/brand';
import { makeImage } from '../apps/server/src/test/fixtures';
import { makeZip } from '../apps/server/src/test/zip-writer';

const PASSWORD = 'e2e-test-password';
const csrf = { [product.csrfHeader]: '1' };
const OWNER_SESSION = path.join(process.env.E2E_DATA_DIR ?? '.', 'owner-session.json');
const files = mkdtempSync(path.join(tmpdir(), 'oproof-e2e-m5-'));

test.describe.serial('API tokens and import', () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    if (existsSync(OWNER_SESSION)) {
      page = await (await browser.newContext({ storageState: OWNER_SESSION })).newPage();
    } else {
      page = await (await browser.newContext()).newPage();
      const setup = await page.request.post('/api/v1/setup', {
        headers: csrf,
        data: {
          orgName: 'Harrow Studio',
          email: 'owner@harrow.test',
          displayName: 'Olive Owner',
          password: PASSWORD,
          sampleProject: false,
        },
      });
      expect(setup.ok()).toBe(true);
    }
    const [a, b, c] = await Promise.all([
      makeImage(600, 400, 'png'),
      makeImage(600, 400, 'jpeg'),
      makeImage(400, 400, 'png'),
    ]);
    writeFileSync(
      path.join(files, 'Pier export.zip'),
      makeZip([
        { name: 'Pier relaunch/Posters/pier-poster_v1.png', data: a, deflate: true },
        { name: 'Pier relaunch/Posters/pier-poster_v2.jpg', data: b },
        { name: 'Pier relaunch/pier-badge.png', data: c, deflate: true },
        { name: 'Harbour fair/fair-flyer.png', data: c },
      ]),
    );
  });

  test('a personal token is shown once and works with the API', async () => {
    await page.goto('/settings');
    await page.getByRole('button', { name: 'New token' }).click();
    const dialog = page.getByRole('dialog', { name: 'New API token' });
    await dialog.getByLabel('Name').fill('Build server');
    await dialog.getByRole('button', { name: 'Create token' }).click();
    const shown = page.getByRole('dialog', { name: 'Your new token' });
    const token = (await shown.locator('code').textContent())!.trim();
    expect(token.startsWith(`${product.code}_`)).toBe(true);
    await shown.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('Build server')).toBeVisible();

    const r = await page.request.get('/api/v1/projects', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(r.ok()).toBe(true);

    await page.getByRole('button', { name: 'Revoke Build server' }).click();
    await page.getByRole('button', { name: 'Revoke token' }).click();
    await expect(page.getByText('You have no tokens.')).toBeVisible();
    const after = await page.request.get('/api/v1/projects', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.status()).toBe(401);
  });

  test('a .zip is previewed, imported, opened and undone', async () => {
    await page.goto('/admin/import');
    await expect(page.getByRole('heading', { name: 'Import projects' })).toBeVisible();
    await page.getByLabel('Archive').setInputFiles(path.join(files, 'Pier export.zip'));
    await page.getByRole('button', { name: 'Upload and preview' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'Ready to import' })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText('3 proofs with 4 versions')).toBeVisible();
    await page
      .locator('details')
      .filter({ hasText: 'pier-poster' })
      .getByText('Check how files were grouped')
      .click();
    await expect(page.getByText('pier-poster_v1.png, pier-poster_v2.jpg')).toBeVisible();

    await page.getByRole('button', { name: 'Import now' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      page.getByText(/Created: 2 projects, 1 folder, 3 proofs, 4 versions/),
    ).toBeVisible();

    await page.goto('/');
    await page
      .getByRole('link', { name: /Pier relaunch/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'Pier relaunch' })).toBeVisible();
    await expect(page.getByRole('article').filter({ hasText: 'pier-badge' })).toBeVisible();

    await page.goto('/admin/import');
    await page.getByRole('link', { name: 'Pier export' }).first().click();
    await page.getByRole('button', { name: 'Undo this import' }).click();
    await page.getByRole('button', { name: 'Undo import' }).click();
    await expect(page.getByRole('status').filter({ hasText: /^Undone$/ })).toBeVisible();
    await page.goto('/');
    await expect(page.getByRole('link', { name: /Pier relaunch|Harbour fair/ })).toHaveCount(0);
  });
});
