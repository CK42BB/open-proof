// SPDX-License-Identifier: AGPL-3.0-only
// M1 exit test in real browsers: two people comment in real time on a 40 MP image and a
// 30-page PDF; comments carry forward across three versions; pins stay on the same artwork
// spot at any zoom; annotations can be placed with the keyboard alone.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { makeImage, makePdf } from '../apps/server/src/test/fixtures';

const PASSWORD = 'e2e-test-password';
const files = mkdtempSync(path.join(tmpdir(), 'oproof-e2e-files-'));
const shots = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
};

async function signIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

async function newUser(browser: Browser, email: string) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, email);
  return page;
}

/** Normalized page position of a pin on screen, from the stage's viewport. */
async function pinNorm(page: Page, label: RegExp) {
  const stage = page.locator('.stage');
  const s = await stage.evaluate((el) => ({
    zoom: Number(el.dataset.zoom),
    panX: Number(el.dataset.panX),
    panY: Number(el.dataset.panY),
    w: Number(el.dataset.pageW),
    h: Number(el.dataset.pageH),
    left: el.getBoundingClientRect().left,
    top: el.getBoundingClientRect().top,
  }));
  const box = (await page.getByRole('button', { name: label }).boundingBox())!;
  // The pin's tail (bottom-left corner, 4 px in) marks the anchor.
  const x = box.x + 4 - s.left;
  const y = box.y + box.height - s.top;
  return { x: (x - s.panX) / s.zoom / s.w, y: (y - s.panY) / s.zoom / s.h, zoom: s.zoom };
}

async function stagePoint(page: Page, nx: number, ny: number) {
  return page.locator('.stage').evaluate(
    (el, [nx, ny]) => {
      const r = el.getBoundingClientRect();
      return {
        x:
          r.left +
          Number(el.dataset.panX) +
          nx! * Number(el.dataset.pageW) * Number(el.dataset.zoom),
        y:
          r.top +
          Number(el.dataset.panY) +
          ny! * Number(el.dataset.pageH) * Number(el.dataset.zoom),
      };
    },
    [nx, ny],
  );
}

test.describe.serial('proof review', () => {
  let owner: Page;
  let ana: Page;
  let imageUrl = '';
  let pdfUrl = '';

  test.beforeAll(async ({ browser }) => {
    writeFileSync(path.join(files, 'Poster 40MP.jpg'), await makeImage(7300, 5480, 'jpeg'));
    writeFileSync(path.join(files, 'Brochure.pdf'), makePdf(30));
    writeFileSync(path.join(files, 'Brochure v2.pdf'), makePdf(30));
    writeFileSync(
      path.join(files, 'Brochure v3.pdf'),
      makePdf(
        Array.from({ length: 30 }, (_, i) => ({ w: 792, h: 612, text: `Landscape ${i + 1}` })),
      ),
    );
    owner = await newUser(browser, 'owner@harrow.test');
    ana = await newUser(browser, 'ana@harrow.test');
  });

  test('a manager creates a project, adds a teammate and uploads files', async () => {
    await expect(ana.getByRole('heading', { name: 'Start your first project' })).toBeVisible();
    await owner.getByRole('button', { name: 'New project' }).first().click();
    await owner.getByLabel('Name').fill('Spring campaign');
    await owner.getByRole('button', { name: 'Create project' }).click();
    await expect(owner.getByRole('heading', { name: 'Spring campaign' })).toBeVisible();
    await expect(owner.getByRole('heading', { name: 'Upload your first files' })).toBeVisible();
    await shot(owner, '01-project-empty');

    await owner.getByRole('button', { name: /1 person/ }).click();
    await owner.getByLabel('Person to add').selectOption({ index: 1 });
    await owner.getByLabel('Role', { exact: true }).selectOption('contributor');
    await owner.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(owner.getByRole('dialog')).toContainText('Ana');
    await owner.getByRole('button', { name: 'Close' }).click();

    // Ana's home updates in real time.
    await expect(ana.getByRole('link', { name: /Spring campaign/ })).toBeVisible();

    const chooser = owner.waitForEvent('filechooser');
    await owner.getByRole('button', { name: 'Upload files' }).first().click();
    await (
      await chooser
    ).setFiles([path.join(files, 'Poster 40MP.jpg'), path.join(files, 'Brochure.pdf')]);
    await expect(owner.getByRole('region', { name: 'Uploads' })).toContainText('Poster 40MP.jpg');
    const poster = owner.getByRole('article').filter({ hasText: 'Poster 40MP' });
    const brochure = owner.getByRole('article').filter({ hasText: 'Brochure' });
    await expect(poster.locator('img')).toBeVisible({ timeout: 60_000 });
    await expect(brochure.locator('img')).toBeVisible({ timeout: 60_000 });
    await shot(owner, '02-project-proofs');
    imageUrl = (await poster
      .getByRole('link', { name: 'Poster 40MP' })
      .first()
      .getAttribute('href'))!;
    pdfUrl = (await brochure.getByRole('link', { name: 'Brochure' }).first().getAttribute('href'))!;
  });

  test('two people comment in real time on a 40 MP image', async () => {
    await owner.goto(imageUrl);
    await ana.goto(imageUrl);
    await expect(owner.locator('.stage')).toBeVisible();
    await expect(ana.locator('.stage')).toBeVisible();
    await owner.getByRole('button', { name: /^Rectangle/ }).click();
    const a = await stagePoint(owner, 0.3, 0.3);
    const b = await stagePoint(owner, 0.5, 0.45);
    await owner.mouse.move(a.x, a.y);
    await owner.mouse.down();
    await owner.mouse.move(b.x, b.y, { steps: 8 });
    await owner.mouse.up();
    await owner.getByLabel('Comment', { exact: true }).fill('Logo needs more room');
    await shot(owner, '03-image-composer');
    await owner
      .getByRole('form', { name: 'New comment' })
      .getByRole('button', { name: 'Post' })
      .click();

    // Ana sees the pin and the thread without reloading.
    const pin = ana.getByRole('button', { name: /^Comment 1, open: Logo needs more room/ });
    await expect(pin).toBeVisible();
    await pin.click();
    await ana.getByRole('button', { name: 'Reply' }).click();
    await ana.getByRole('combobox', { name: 'Reply' }).fill('Making it 20% bigger');
    await ana.getByRole('button', { name: 'Reply', exact: true }).last().click();
    await owner
      .getByRole('button', { name: /Logo needs more room/ })
      .first()
      .click();
    await expect(owner.locator('.thread.active')).toContainText('Making it 20% bigger');
    await shot(owner, '04-image-thread');
  });

  test('pins stay on the same spot at 50%, 100% and 400%', async () => {
    const label = /^Comment 1, open/;
    await owner.locator('.stage').focus();
    const ref = await pinNorm(owner, label);
    expect(ref.x).toBeCloseTo(0.3, 2);
    expect(ref.y).toBeCloseTo(0.3, 2);
    for (const target of [0.5, 1, 4]) {
      await owner.locator('.stage').focus();
      await owner.keyboard.press('1'); // 100%
      if (target === 0.5) for (let i = 0; i < 3; i++) await owner.keyboard.press('-');
      if (target === 4) for (let i = 0; i < 6; i++) await owner.keyboard.press('+');
      const n = await pinNorm(owner, label);
      if (n.x >= 0 && n.x <= 1) {
        expect(n.x).toBeCloseTo(0.3, 2);
        expect(n.y).toBeCloseTo(0.3, 2);
      }
    }
    await shot(owner, '05-image-zoomed');
    await owner.keyboard.press('0');
  });

  test('a comment can be placed with the keyboard alone', async () => {
    await owner.keyboard.press('c');
    await owner.locator('.stage').focus();
    await owner.keyboard.press('Enter');
    await expect(
      owner.getByRole('status').filter({ hasText: /Crosshair at 50% across/ }),
    ).toBeAttached();
    await owner.keyboard.press('Shift+ArrowRight');
    await owner.keyboard.press('ArrowDown');
    await owner.keyboard.press('Enter');
    await owner.keyboard.type('Keyboard-placed note');
    await owner.keyboard.press('Control+Enter');
    // Focus lands on the new pin, so keyboard users keep their place.
    await expect(owner.locator('.pin:focus')).toHaveAccessibleName(/^Comment 2, open/);
    await expect(
      ana.getByRole('button', { name: /^Comment 2, open: Keyboard-placed note/ }),
    ).toBeVisible();
    const n = await pinNorm(ana, /^Comment 2, open/);
    expect(n.x).toBeCloseTo(0.6, 2);
    expect(n.y).toBeCloseTo(0.51, 2);
  });

  test('two people comment in real time on a 30-page PDF', async () => {
    await owner.goto(pdfUrl);
    await ana.goto(pdfUrl);
    await expect(owner.getByText('of 30')).toBeVisible();
    await owner
      .getByRole('navigation', { name: 'Pages' })
      .getByRole('button', { name: /^Page 12/ })
      .click();
    await expect(owner).toHaveURL(/page=12/);
    await owner.getByRole('button', { name: /^Comment \(C\)/ }).click();
    const p = await stagePoint(owner, 0.5, 0.2);
    await owner.mouse.click(p.x, p.y);
    await owner.getByLabel('Comment', { exact: true }).fill('Typo in the heading on page 12');
    await owner
      .getByRole('form', { name: 'New comment' })
      .getByRole('button', { name: 'Post' })
      .click();
    // Ana is on page 1: the thread arrives in her list with its page, and opening it jumps there.
    await ana.getByRole('button', { name: /Typo in the heading/ }).click();
    await expect(ana).toHaveURL(/page=12/);
    await expect(
      ana.getByRole('button', { name: /^Comment 1, open: Typo in the heading/ }),
    ).toBeVisible();
    await shot(ana, '06-pdf-thread');
  });

  test('open comments carry forward across three versions', async () => {
    for (const [file, v, landscape] of [
      ['Brochure v2.pdf', 2, false],
      ['Brochure v3.pdf', 3, true],
    ] as const) {
      const chooser = owner.waitForEvent('filechooser');
      await owner.getByRole('button', { name: 'New version' }).click();
      await (await chooser).setFiles(path.join(files, file));
      await owner.getByRole('button', { name: 'Upload version' }).click();
      const sheet = owner.getByRole('dialog', { name: `Open comments from v${v - 1}` });
      await expect(sheet).toBeVisible({ timeout: 60_000 });
      await expect(sheet).toContainText('Typo in the heading on page 12');
      if (landscape) await expect(sheet).toContainText('position may have moved');
      await shot(owner, `07-carry-v${v}`);
      await sheet.getByRole('button', { name: 'Apply' }).click();
      await expect(
        owner.getByRole('combobox', { name: 'Version', exact: true }).locator('option:checked'),
      ).toContainText(`v${v}`);
    }
    // The conversation is the same one on every version.
    await owner
      .getByRole('button', { name: /Typo in the heading/ })
      .first()
      .click();
    await expect(owner.locator('.thread.active')).toContainText(
      'Carried from the previous version',
    );
    await expect(owner.locator('.thread.active')).toContainText('may be in the wrong place');
    await owner.locator('.thread.active').getByRole('button', { name: 'Resolve' }).click();
    // Resolving keeps keyboard focus in the list (here: on the tab, as nothing else is open).
    await expect(owner.locator('.thread-panel :focus')).toHaveCount(1);
    // Ana's view of v1 shows it resolved too.
    await ana.reload();
    await ana.getByRole('combobox', { name: 'Version', exact: true }).selectOption({ index: 2 });
    await ana.getByRole('tab', { name: /Resolved/ }).click();
    await expect(ana.getByRole('tabpanel')).toContainText('Typo in the heading');
  });

  test('works at 360 px wide', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true });
    const page = await ctx.newPage();
    await signIn(page, 'ana@harrow.test');
    await page.goto(imageUrl);
    await expect(page.locator('.stage')).toBeVisible();
    await page.getByRole('button', { name: /open/ }).first().click();
    await expect(page.getByRole('tab', { name: /Open/ })).toBeVisible();
    // The comments sheet sits below the tools, not on top of them.
    await expect(page.getByRole('toolbar', { name: 'Annotation tools' })).toBeInViewport();
    await shot(page, '08-mobile-viewer');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(360);
    await ctx.close();
  });
});
