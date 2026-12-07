// SPDX-License-Identifier: AGPL-3.0-only
// M4 in a real browser: the quick switcher (Ctrl/⌘-K) finds a proof and opens it; the search
// page finds a comment; an admin creates a label, a proof gets it and the project page filters
// by it; the verification page says a fresh certificate matches the live record.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { product } from '@opensuite/brand';
import { makeImage } from '../apps/server/src/test/fixtures';

const PASSWORD = 'e2e-test-password';
const PROJECT = 'Quayside campaign';
const csrf = { [product.csrfHeader]: '1' };
const OWNER_SESSION = path.join(process.env.E2E_DATA_DIR ?? '.', 'owner-session.json');
const files = mkdtempSync(path.join(tmpdir(), 'oproof-e2e-m4-'));

test.describe.serial('search, quick switcher, labels and certificates', () => {
  // One sign-in for the whole file (sign-in is rate limited per address).
  let page: Page;
  let projectUrl = '';
  let posterId = '';

  test.beforeAll(async ({ browser }) => {
    writeFileSync(path.join(files, 'Quayside poster.png'), await makeImage(1200, 1600, 'png'));
    writeFileSync(path.join(files, 'Quayside flyer.png'), await makeImage(800, 1100, 'png'));
    // After the foundation spec, reuse the owner's saved session. Run on its own, the server is
    // fresh: set it up through the API, which signs in. Sign-in is rate limited per address,
    // so neither path uses the sign-in form.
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
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();

    await page.getByRole('button', { name: 'New project' }).first().click();
    await page.getByLabel('Name').fill(PROJECT);
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('heading', { name: PROJECT })).toBeVisible();
    projectUrl = new URL(page.url()).pathname;
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload files' }).first().click();
    await (
      await chooser
    ).setFiles([path.join(files, 'Quayside poster.png'), path.join(files, 'Quayside flyer.png')]);
    for (const name of ['Quayside poster', 'Quayside flyer'])
      await expect(page.getByRole('article').filter({ hasText: name }).locator('img')).toBeVisible({
        timeout: 60_000,
      });
    const href = await page
      .getByRole('article')
      .filter({ hasText: 'Quayside poster' })
      .getByRole('link', { name: 'Quayside poster' })
      .first()
      .getAttribute('href');
    posterId = href!.split('/').pop()!;
  });
  test.afterAll(async () => {
    await page?.context().close();
  });

  test('Ctrl-K finds a proof by name and opens it; Esc returns focus', async () => {
    // The header button opens the switcher; Escape closes it and focus goes back.
    const button = page.getByRole('button', { name: /^Quick switcher/ });
    await button.click();
    const box = page.getByRole('combobox', { name: 'Find a project, proof or comment' });
    await expect(box).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(box).toBeHidden();
    await expect(button).toBeFocused();

    await page.keyboard.press('Control+k');
    await expect(box).toBeFocused();
    await box.fill('poster');
    const option = page.getByRole('option', { name: /Quayside poster/ });
    await expect(option).toBeVisible();
    await expect(option).toHaveAttribute('aria-selected', 'true');
    await box.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/proofs/${posterId}`));
    await expect(page.locator('.stage')).toBeVisible();

    // It works in the viewer too, and finds projects by name.
    await page.keyboard.press('Control+k');
    await box.fill('quayside camp');
    await expect(page.getByRole('option', { name: new RegExp(PROJECT) })).toBeVisible();
    await box.press('Enter');
    await expect(page.getByRole('heading', { name: PROJECT, level: 1 })).toBeVisible();
  });

  test('the search page finds a comment and opens it with the thread selected', async () => {
    const proof = await (await page.request.get(`/api/v1/proofs/${posterId}`)).json();
    const res = await page.request.post(`/api/v1/versions/${proof.currentVersion.id}/threads`, {
      headers: csrf,
      data: { body: 'Make the lighthouse beam brighter' },
    });
    expect(res.ok()).toBe(true);
    const thread = await res.json();

    // Navigate inside the app (no reloads): the server's per-address request limit is shared
    // by the whole e2e run.
    await page.getByRole('link', { name: 'Search', exact: true }).click();
    await page.getByLabel('Search proofs, comments and PDF text').fill('lighthouse');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(/\/search\?q=lighthouse/);
    const result = page.getByRole('link', { name: /Comment \d+ on Quayside poster/ });
    await expect(result).toBeVisible();
    await expect(page.locator('.search-results mark').first()).toHaveText(/lighthouse/i);
    await result.click();
    await expect(page).toHaveURL(new RegExp(`thread=${thread.id}`));

    await page.goBack();
    await page.getByLabel('Search proofs, comments and PDF text').fill('zzqxnothing');
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Nothing matches “zzqxnothing”' }),
    ).toBeVisible();
  });

  test('an admin creates a label; a proof gets it; the project filters by it', async () => {
    await page.getByRole('link', { name: 'Administration' }).click();
    await page.getByRole('link', { name: 'Labels' }).click();
    await page.getByLabel('Name').fill('Print');
    await page.getByRole('radio', { name: 'Blue' }).check();
    await page.getByRole('button', { name: 'Add label' }).click();
    await expect(page.getByRole('list').filter({ hasText: 'Print' })).toBeVisible();

    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Find a project, proof or comment' }).fill('poster');
    await expect(page.getByRole('option', { name: /Quayside poster/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'File information' }).click();
    await page.getByRole('button', { name: 'Change labels' }).click();
    const box = page.getByRole('checkbox', { name: 'Print' });
    await box.click();
    await expect(box).toBeChecked();
    await expect(page.getByRole('list', { name: 'Labels' })).toContainText('Print');

    await page.getByRole('link', { name: 'Back to the project' }).click();
    await expect(page).toHaveURL(new RegExp(`${projectUrl}$`));
    const poster = page.getByRole('article').filter({ hasText: 'Quayside poster' });
    const flyer = page.getByRole('article').filter({ hasText: 'Quayside flyer' });
    await expect(poster.getByRole('list', { name: 'Labels' })).toContainText('Print');
    await expect(flyer).toBeVisible();
    await page.getByLabel('Filter by label').selectOption({ label: 'Print' });
    await expect(poster).toBeVisible();
    await expect(flyer).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: '1 proof with Print' })).toBeVisible();
  });

  test('the verification page says a fresh certificate matches', async () => {
    const res = await page.request.post(`/api/v1/proofs/${posterId}/certificates`, {
      headers: csrf,
      data: {},
    });
    expect(res.ok()).toBe(true);
    const cert = await res.json();
    await page.goto(`/verify/${cert.id}`);
    await expect(page.getByText('This certificate matches the live record')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Download the PDF' })).toHaveAttribute(
      'href',
      `/api/v1/certificates/${cert.id}/pdf`,
    );
    await page.goto('/verify/01JUNKJUNKJUNKJUNKJUNKJUNK');
    await expect(page.getByRole('heading', { name: 'Certificate not found' })).toBeVisible();
  });
});
