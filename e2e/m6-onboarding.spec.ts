// SPDX-License-Identifier: AGPL-3.0-only
// M6 in a real browser: a new teammate sees the first-review checklist and can close it for
// good; every shortcut is on one printable page; the app is installable (manifest, icons,
// service worker).
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { product } from '@opensuite/brand';

const PASSWORD = 'e2e-test-password';
const csrf = { [product.csrfHeader]: '1' };
const OWNER_SESSION = path.join(process.env.E2E_DATA_DIR ?? '.', 'owner-session.json');

test('a new teammate gets the first-review checklist and can close it', async ({ browser }) => {
  const owner = await browser.newContext({ storageState: OWNER_SESSION });
  const invite = await owner.request.post('/api/v1/invites', { headers: csrf, data: {} });
  expect(invite.ok()).toBe(true);
  const { code } = await invite.json();
  await owner.close();

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const reg = await page.request.post('/api/v1/auth/register', {
    headers: csrf,
    data: {
      inviteCode: code,
      email: 'nia@harrow.test',
      displayName: 'Nia New',
      password: PASSWORD,
    },
  });
  expect(reg.ok()).toBe(true);
  await page.goto('/');
  const card = page.getByRole('region', { name: 'Your first review in a minute' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('listitem')).toHaveCount(4);
  await expect(card.getByLabel('Not done')).toHaveCount(4);
  await card.getByRole('button', { name: 'Close the first-review checklist' }).click();
  await expect(card).toBeHidden();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await expect(card).toBeHidden();
  await ctx.close();
});

test('all shortcuts are on one printable page', async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: OWNER_SESSION })).newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.keyboard.press('?');
  await page.getByRole('link', { name: 'All shortcuts on one printable page' }).click();
  await expect(page.getByRole('heading', { name: 'Keyboard shortcuts', level: 1 })).toBeVisible();
  for (const h of ['Everywhere', 'Images and PDFs', 'Video', 'Audio'])
    await expect(page.getByRole('heading', { name: h, level: 2 })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'J / K / L' })).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print' })).toBeHidden();
});

test('the app is installable: manifest, icons and a service worker', async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: OWNER_SESSION })).newPage();
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({ name: product.name, display: 'standalone', start_url: '/' });
  for (const icon of manifest.icons) {
    const r = await page.request.get(icon.src);
    expect(r.ok(), icon.src).toBe(true);
  }
  expect(manifest.icons.some((i: { sizes: string }) => i.sizes === '512x512')).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(new URL(scope).pathname).toBe('/');
});

test('administration opens on an overview, and lists guests', async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: OWNER_SESSION })).newPage();
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/overview$/);
  for (const h of ['Work', 'Storage', 'Previews'])
    await expect(page.getByRole('heading', { name: h, level: 2 })).toBeVisible();
  await expect(page.getByText('Uploaded files')).toBeVisible();
  await page.getByRole('link', { name: 'Guests', exact: true }).click();
  await expect(page.getByRole('heading', { name: /guests?$|No guests yet/ })).toBeVisible();
});
