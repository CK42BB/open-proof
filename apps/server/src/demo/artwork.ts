// SPDX-License-Identifier: AGPL-3.0-only
// Demo artwork, drawn at run time from SVG: original work for the fictional brands in the demo
// (Tidewell Coffee, Northvane Bicycles). No stock images, fonts or third-party marks.
import sharp from 'sharp';
import { makeImagePdf } from '../lib/pdf-writer.js';

export const FONT = 'font-family="\'Helvetica Neue\', Helvetica, Arial, sans-serif"';

export const svgDoc = (w: number, h: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

export const raster = (svg: string, format: 'png' | 'jpeg' = 'png') =>
  format === 'jpeg'
    ? sharp(Buffer.from(svg)).flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer()
    : sharp(Buffer.from(svg)).png().toBuffer();

/** A coffee cup with steam, centered at (cx, cy) with the given scale. */
const cup = (cx: number, cy: number, s: number, fill = '#f6efe4', ink = '#2d1b12') => `
  <g transform="translate(${cx} ${cy}) scale(${s})">
    <path d="M-120 -40 h240 l-26 170 a40 40 0 0 1 -40 34 h-108 a40 40 0 0 1 -40 -34 z" fill="${fill}" stroke="${ink}" stroke-width="10"/>
    <path d="M118 0 a46 46 0 0 1 0 92 h-14" fill="none" stroke="${ink}" stroke-width="10"/>
    <ellipse cx="0" cy="-40" rx="120" ry="18" fill="#7a4a2b" stroke="${ink}" stroke-width="10"/>
    <path d="M-40 -90 c-30 -40 30 -60 0 -110 M20 -90 c-30 -40 30 -60 0 -110 M80 -96 c-24 -32 24 -50 0 -90" fill="none" stroke="${ink}" stroke-width="9" stroke-linecap="round" opacity=".55"/>
    <path d="M-150 204 h300" stroke="${ink}" stroke-width="10" stroke-linecap="round"/>
  </g>`;

const waves = (w: number, y: number, color: string, amp = 30) =>
  `<path d="M0 ${y} ${Array.from({ length: 8 }, (_, i) => `q ${w / 16} ${i % 2 ? amp : -amp} ${w / 8} 0`).join(' ')} V ${y + 2000} H 0 Z" fill="${color}"/>`;

/** Spring launch poster, 3600 × 5400 px (large enough for Deep Zoom). v2 answers v1's comments. */
export function poster(version: 1 | 2) {
  const W = 3600;
  const H = 5400;
  const headline = version === 1 ? 'Spring, poured slowly.' : 'Spring, poured slowly.';
  const weight = version === 1 ? 400 : 800;
  const logoX = version === 1 ? 140 : 300;
  const body = `
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f7d9b8"/><stop offset=".6" stop-color="#f2b38a"/><stop offset="1" stop-color="#d9784f"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#sky)"/>
    <circle cx="${W * 0.7}" cy="1500" r="760" fill="#fbe8c8" opacity=".85"/>
    ${waves(W, 3500, '#2f6f73', 60)}
    ${waves(W, 3800, '#235457', 45)}
    ${cup(W / 2, 2500, 5.2)}
    <text x="${logoX}" y="420" ${FONT} font-size="${version === 1 ? 150 : 190}" font-weight="800" letter-spacing="30" fill="#2d1b12">TIDEWELL</text>
    <text x="${logoX}" y="540" ${FONT} font-size="70" letter-spacing="14" fill="#2d1b12">COFFEE ROASTERS</text>
    <text x="300" y="4300" ${FONT} font-size="300" font-weight="${weight}" fill="#fdf6ec">${headline}</text>
    <text x="300" y="4560" ${FONT} font-size="120" fill="#fdf6ec" opacity=".9">New single-origin pour-overs, from April ${version === 1 ? 14 : 12}.</text>
    ${
      version === 2
        ? `<rect x="300" y="4760" width="1500" height="240" rx="120" fill="#fdf6ec"/><text x="1050" y="4920" ${FONT} font-size="110" font-weight="700" text-anchor="middle" fill="#235457">Try a free tasting</text>`
        : ''
    }
    <text x="300" y="5200" ${FONT} font-size="80" fill="#fdf6ec" opacity=".8">14 Quay Street · Open daily 7–5</text>`;
  return raster(svgDoc(W, H, body), 'jpeg');
}

/** Square social post, 1080 × 1080. */
export function socialSquare() {
  const body = `
    <rect width="1080" height="1080" fill="#235457"/>
    <circle cx="820" cy="260" r="200" fill="#f2b38a"/>
    ${cup(420, 620, 1.6, '#fdf6ec', '#10292b')}
    <text x="80" y="160" ${FONT} font-size="96" font-weight="800" fill="#fdf6ec">Cold brew</text>
    <text x="80" y="250" ${FONT} font-size="96" font-weight="300" fill="#fdf6ec">season is here</text>
    <text x="80" y="1010" ${FONT} font-size="40" letter-spacing="10" fill="#fdf6ec">TIDEWELL COFFEE</text>`;
  return raster(svgDoc(1080, 1080, body));
}

/** Vertical story, 1080 × 1920. */
export function story() {
  const body = `
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbe8c8"/><stop offset="1" stop-color="#f2b38a"/></linearGradient></defs>
    <rect width="1080" height="1920" fill="url(#g)"/>
    ${cup(540, 900, 2.2)}
    <text x="540" y="300" ${FONT} font-size="110" font-weight="800" text-anchor="middle" fill="#2d1b12">Slow mornings</text>
    <text x="540" y="1500" ${FONT} font-size="60" text-anchor="middle" fill="#2d1b12">Pour-overs from 7 am</text>
    <rect x="290" y="1640" width="500" height="120" rx="60" fill="#235457"/>
    <text x="540" y="1720" ${FONT} font-size="54" font-weight="700" text-anchor="middle" fill="#fdf6ec">Swipe up</text>`;
  return raster(svgDoc(1080, 1920, body));
}

/** The Tidewell logo, as an SVG file (it's reviewed as vector artwork). */
export const logoSvg = () =>
  Buffer.from(
    svgDoc(
      800,
      320,
      `<rect width="800" height="320" fill="#fdf6ec"/>
       <g transform="translate(60 60)"><circle cx="100" cy="100" r="100" fill="#235457"/>
       <path d="M10 120 q 22 -24 45 0 t 45 0 t 45 0 t 45 0" fill="none" stroke="#fdf6ec" stroke-width="14" stroke-linecap="round"/>
       <path d="M30 80 q 18 -20 35 0 t 35 0 t 35 0 t 35 0" fill="none" stroke="#f2b38a" stroke-width="12" stroke-linecap="round"/></g>
       <text x="300" y="175" ${FONT} font-size="92" font-weight="800" letter-spacing="10" fill="#2d1b12">TIDEWELL</text>
       <text x="304" y="232" ${FONT} font-size="34" letter-spacing="9" fill="#2d1b12">COFFEE ROASTERS</text>`,
    ),
  );

const pagePx = { w: 1240, h: 1754 }; // A5 at 300 dpi
const pagePt = { w: 420, h: 595 };

export async function pages(svgs: string[], px = pagePx, pt = pagePt) {
  const out = [];
  for (const s of svgs) out.push({ jpeg: await raster(svgDoc(px.w, px.h, s), 'jpeg'), px, pt });
  return makeImagePdf(out);
}

const MENU: Array<[string, Array<[string, string]>]> = [
  [
    'Pour-over',
    [
      ['Ethiopia Guji', '5.50'],
      ['Colombia Huila', '5.00'],
      ['Kenya Nyeri', '6.00'],
    ],
  ],
  [
    'Espresso',
    [
      ['Espresso', '3.00'],
      ['Flat white', '4.20'],
      ['Cortado', '3.80'],
      ['Oat latte', '4.60'],
    ],
  ],
  [
    'Cold',
    [
      ['Cold brew', '4.50'],
      ['Tonic espresso', '5.20'],
      ['Iced latte', '4.80'],
    ],
  ],
  [
    'Bakery',
    [
      ['Cardamom bun', '3.40'],
      ['Rye sourdough toast', '4.00'],
      ['Olive oil cake', '3.80'],
    ],
  ],
];

/** Four-page A5 menu card (PDF). */
export function menuPdf() {
  const cover = `<rect width="1240" height="1754" fill="#235457"/>${waves(1240, 1300, '#2f6f73', 40)}
    ${cup(620, 760, 2.4, '#fdf6ec', '#10292b')}
    <text x="620" y="300" ${FONT} font-size="120" font-weight="800" letter-spacing="20" text-anchor="middle" fill="#fdf6ec">TIDEWELL</text>
    <text x="620" y="390" ${FONT} font-size="52" letter-spacing="12" text-anchor="middle" fill="#fdf6ec">SPRING MENU</text>`;
  const inner = MENU.slice(0, 3).map(
    ([title, items], i) => `<rect width="1240" height="1754" fill="#fdf6ec"/>
      <text x="120" y="260" ${FONT} font-size="96" font-weight="800" fill="#235457">${title}</text>
      <rect x="120" y="300" width="200" height="10" fill="#f2b38a"/>
      ${items
        .map(
          (
            [name, price],
            j,
          ) => `<text x="120" y="${480 + j * 170}" ${FONT} font-size="62" fill="#2d1b12">${name}</text>
            <text x="1120" y="${480 + j * 170}" ${FONT} font-size="62" text-anchor="end" fill="#2d1b12">${price}</text>
            <rect x="120" y="${520 + j * 170}" width="1000" height="3" fill="#2d1b12" opacity=".15"/>`,
        )
        .join('')}
      <text x="620" y="1650" ${FONT} font-size="36" text-anchor="middle" fill="#2d1b12" opacity=".6">${i + 2}</text>`,
  );
  return pages([cover, ...inner]);
}

/** A bicycle, drawn with circles and lines. */
const bike = (x: number, y: number, s: number, color: string) => `
  <g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="#1d2433" stroke-width="12" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="0" cy="0" r="160"/><circle cx="520" cy="0" r="160"/>
    <path d="M0 0 L190 -260 L430 -260 L520 0 M190 -260 L260 0 L0 0 M260 0 L430 -260" stroke="${color}" stroke-width="22"/>
    <path d="M150 -320 h90 M410 -300 l30 -80 h70"/>
  </g>`;

/** Eight-page catalogue spread set (landscape letter). */
export function cataloguePdf(version: 1 | 2 = 1) {
  const px = { w: 1650, h: 1275 };
  const pt = { w: 792, h: 612 };
  const models: Array<[string, string, string]> = [
    ['Harbor 1', '#d1495b', 'Everyday city bike, 9 speeds'],
    ['Ridge 3', '#2e86ab', 'Gravel frame, wide tyres'],
    ['Lumen E', '#f4a259', 'Electric assist, 80 km range'],
    ['Pocket', '#5b8e7d', 'Folds in ten seconds'],
    ['Tandem T2', '#8e6c8a', 'Two riders, one frame'],
    ['Kid 20', '#e4c443', 'For riders aged 6–9'],
  ];
  const cover = `<rect width="1650" height="1275" fill="#1d2433"/>
    ${bike(470, 860, 1.1, '#f4a259')}
    <text x="100" y="200" ${FONT} font-size="120" font-weight="800" fill="#ffffff">NORTHVANE</text>
    <text x="100" y="300" ${FONT} font-size="60" fill="#ffffff" opacity=".8">The ${version === 1 ? '2027' : '2027'} collection</text>`;
  const spreads = models.map(
    ([name, color, line], i) => `<rect width="1650" height="1275" fill="#f5f3ef"/>
      <rect x="0" y="0" width="760" height="1275" fill="${color}" opacity=".18"/>
      ${bike(150, 820, 0.85, color)}
      <text x="880" y="300" ${FONT} font-size="110" font-weight="800" fill="#1d2433">${name}</text>
      <text x="880" y="400" ${FONT} font-size="52" fill="#1d2433">${line}</text>
      <text x="880" y="560" ${FONT} font-size="40" fill="#1d2433" opacity=".75">Frame: ${i % 2 ? 'aluminium' : 'steel'} · Sizes: S M L</text>
      <text x="880" y="630" ${FONT} font-size="40" fill="#1d2433" opacity=".75">Weight: ${11 + i} kg</text>
      <text x="880" y="760" ${FONT} font-size="72" font-weight="700" fill="#1d2433">From ${version === 2 && i === 2 ? '2,390' : `${(690 + i * 340).toLocaleString('en-US')}`}</text>
      <text x="1560" y="1200" ${FONT} font-size="32" text-anchor="end" fill="#1d2433" opacity=".5">${i + 2}</text>`,
  );
  const back = `<rect width="1650" height="1275" fill="#1d2433"/>
    <text x="825" y="640" ${FONT} font-size="64" text-anchor="middle" fill="#ffffff">Ride with us · northvane.example</text>`;
  return pages([cover, ...spreads, back], px, pt);
}
