// SPDX-License-Identifier: AGPL-3.0-only
// Renders the README hero and the GitHub social preview from real product screenshots
// (pnpm screenshots) and the brand corpus. No stock art, no generated images, no network.
// Usage: pnpm build && pnpm screenshots && pnpm marketing
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { brand, glyphs, product } from '@opensuite/brand';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const OUT = path.join(ROOT, 'docs/images/marketing');
mkdirSync(OUT, { recursive: true });
const shot = (n) =>
  `data:image/png;base64,${readFileSync(path.join(ROOT, `docs/images/screenshots/${n}.png`)).toString('base64')}`;
const c = brand.tokens.color.light;
const mark = (svg) => svg.replace('stroke="currentColor"', 'stroke="#ffffff"');

const page = (w, h, body) => `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: ${w}px; height: ${h}px; overflow: hidden; font-family: ${brand.tokens.font.sans}; color: #fff;
    background: radial-gradient(120% 90% at 85% 10%, ${c.brand} 0%, ${c['nav-bg']} 55%, #0d0b1c 100%); -webkit-font-smoothing: antialiased; }
  .brand { display: flex; align-items: center; gap: 14px; font-weight: 700; font-size: 30px; }
  .brand span { display: inline-flex; width: 44px; height: 44px; border-radius: 11px; background: ${c.brand}; align-items: center; justify-content: center; }
  .brand svg { width: 28px; height: 28px; }
  h1 { font-size: 76px; line-height: 1.02; letter-spacing: -.035em; font-weight: 800; }
  .sub { font-size: 26px; line-height: 1.45; color: rgba(255,255,255,.8); }
  .chips { display: flex; flex-wrap: wrap; gap: 10px; }
  .chip { padding: 8px 14px; border-radius: 10px; background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.18); font-weight: 600; font-size: 18px; }
  .frame { position: absolute; border-radius: 14px; overflow: hidden; background: #fff;
    box-shadow: 0 40px 120px rgba(5,3,30,.55), 0 0 0 1px rgba(255,255,255,.14); }
  .frame img { display: block; width: 100%; }
</style></head><body>${body}</body></html>`;

const hero = page(
  1600,
  800,
  `<div style="position:absolute;left:80px;top:80px;width:620px;display:flex;flex-direction:column;gap:28px">
     <div class="brand"><span>${mark(glyphs.proof)}</span>${product.name}</div>
     <h1>Creative review<br>you own.</h1>
     <p class="sub">Comment on the exact spot, keep every version and conversation, and run it in one container for your whole team.</p>
     <div class="chips"><span class="chip">Open source · AGPL</span><span class="chip">Self-hosted</span><span class="chip">No per-seat fees</span><span class="chip">Bring your review history</span></div>
   </div>
   <div class="frame" style="left:760px;top:110px;width:980px"><img src="${shot('viewer')}"></div>
   <div class="frame" style="left:1290px;top:470px;width:230px;border-radius:22px"><img src="${shot('mobile')}"></div>`,
);

const social = page(
  1280,
  640,
  `<div style="position:absolute;left:64px;top:64px;width:520px;display:flex;flex-direction:column;gap:24px">
     <div class="brand"><span>${mark(glyphs.proof)}</span>${product.name}</div>
     <h1 style="font-size:60px">Creative review<br>you own.</h1>
     <p class="sub" style="font-size:22px">${brand.products.proof.descriptor}, self-hosted and open source.</p>
   </div>
   <div class="frame" style="left:620px;top:90px;width:820px"><img src="${shot('versions')}"></div>`,
);

const browser = await chromium.launch();
for (const [name, html, w, h] of [
  ['hero.png', hero, 1600, 800],
  ['social-preview.png', social, 1280, 640],
]) {
  const p = await browser.newPage({
    viewport: { width: w, height: h },
    deviceScaleFactor: name === 'hero.png' ? 2 : 1,
  });
  await p.setContent(html, { waitUntil: 'load' });
  await p.screenshot({ path: path.join(OUT, name) });
  console.log(`  ${name}`);
  await p.close();
}
await browser.close();
