// SPDX-License-Identifier: AGPL-3.0-only
// M0 flows in a real browser: setup wizard → shell → invite → register → sign out / in,
// themes, and the 360 px layout.
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { product } from '@opensuite/brand';

const PASSWORD = 'e2e-test-password';
const OWNER_SESSION = path.join(process.env.E2E_DATA_DIR ?? '.', 'owner-session.json');
let inviteUrl = '';

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

test.describe.serial('foundation', () => {
  test('first run: the setup wizard creates the org and lands in the app', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page).toHaveTitle(new RegExp(product.name));
    await page.getByLabel('Organization name').fill('Harrow Studio');
    await page.getByLabel('Your name').fill('Olive Owner');
    await page.getByLabel('Your email').fill('owner@harrow.test');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(page.getByRole('heading', { name: 'What will you review most?' })).toBeVisible();
    await page.getByText('Video and audio').click();
    await page.getByRole('switch', { name: 'Add an example project' }).uncheck();
    await page.getByRole('button', { name: 'Finish setup' }).click();

    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toContainText('Harrow Studio');
    await expect(page.getByRole('link', { name: 'Administration' })).toBeVisible();
    // Later specs reuse the owner's session instead of signing in again (sign-in is rate
    // limited per address).
    await page.context().storageState({ path: OWNER_SESSION });
  });

  test('an admin creates an invite link', async ({ page }) => {
    await signIn(page, 'owner@harrow.test');
    await page.getByRole('link', { name: 'Invite your team' }).click();
    await expect(page.getByRole('link', { name: 'Invites', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.getByRole('button', { name: 'Invite people' }).click();
    await page.getByLabel('Email (optional)').fill('ana@harrow.test');
    await page.getByRole('button', { name: 'Create invite' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite created' });
    await expect(dialog).toContainText('ana@harrow.test');
    inviteUrl = (await dialog.locator('.secret-box span').first().textContent()) ?? '';
    expect(inviteUrl).toMatch(/\/invite\/[\w-]+$/);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('list')).toContainText('ana@harrow.test');
  });

  test('the invited person registers and sees a member view', async ({ page }) => {
    await page.goto(new URL(inviteUrl).pathname);
    await expect(page.getByRole('heading', { name: 'Join Harrow Studio' })).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveValue('ana@harrow.test');
    await page.getByLabel('Your name').fill('Ana Reyes');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Administration' })).toHaveCount(0);

    // The used invite no longer works.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.goto(new URL(inviteUrl).pathname);
    await expect(page.getByRole('heading', { name: 'This invite has expired' })).toBeVisible();
  });

  test('sign-in returns people to the page they asked for', async ({ page }) => {
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fsettings/);
    await page.getByLabel('Email').fill('ana@harrow.test');
    await page.getByLabel('Password').fill('wrong-password-x');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('don’t match');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  });

  test('theme and density preferences apply and persist', async ({ page }) => {
    await signIn(page, 'ana@harrow.test');
    await page.goto('/settings');
    await page.getByLabel('Theme').selectOption('dark');
    await page.getByLabel('Density').selectOption('compact');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('works at 360 px with a collapsible nav', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } });
    const page = await ctx.newPage();
    await signIn(page, 'owner@harrow.test');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Administration' })).toBeHidden();
    await page.getByRole('button', { name: 'Menu' }).click();
    await nav.getByRole('link', { name: 'Administration' }).click();
    await expect(page.getByRole('heading', { name: 'Administration' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow).toBe(false);
    await ctx.close();
  });
});
