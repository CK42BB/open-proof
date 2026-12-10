// SPDX-License-Identifier: AGPL-3.0-only
// Artwork for the sample project (PRD B-2), drawn at run time from SVG for a fictional bakery,
// "Meadowlark Bakery". Original work: no stock images, fonts or third-party marks.
import { FONT, pages, raster, svgDoc } from './artwork.js';

const CREAM = '#fbf3e4';
const CRUST = '#c98a4b';
const INK = '#3b2614';

const loaf = (x: number, y: number, s: number) => `
  <g transform="translate(${x} ${y}) scale(${s})">
    <ellipse cx="0" cy="0" rx="160" ry="70" fill="${CRUST}" stroke="#5a3519" stroke-width="8"/>
    <path d="M-90 -22 q24 -28 48 0 M-20 -34 q24 -28 48 0 M50 -22 q24 -28 48 0" fill="none" stroke="#5a3519" stroke-width="8" stroke-linecap="round"/>
  </g>`;

/**
 * Web banner, 2400 × 800. Each version answers the previous one's comments:
 * v2 enlarges the headline and fixes the price; v3 uses the shop-sign green and adds the button.
 */
export function banner(version: 1 | 2 | 3) {
  const W = 2400;
  const H = 800;
  const bg = version === 3 ? '#2f4a3a' : '#e9c99a';
  const ink = version === 3 ? CREAM : INK;
  const size = version === 1 ? 96 : 140;
  const price = version === 1 ? '£4.00' : '£4.50';
  const body = `
    <rect width="${W}" height="${H}" fill="${bg}"/>
    <circle cx="1950" cy="180" r="150" fill="#ffd27a" opacity=".85"/>
    ${loaf(1800, 560, 2.2)}
    <text x="120" y="150" ${FONT} font-size="44" font-weight="800" letter-spacing="10" fill="${ink}">MEADOWLARK BAKERY</text>
    <text x="120" y="${version === 1 ? 330 : 380}" ${FONT} font-size="${size}" font-weight="800" fill="${ink}">Sourdough Saturdays</text>
    <text x="120" y="${version === 1 ? 420 : 480}" ${FONT} font-size="54" fill="${ink}" opacity=".9">A country loaf and a coffee for ${price}</text>
    ${
      version === 3
        ? `<rect x="120" y="560" width="520" height="120" rx="60" fill="${CREAM}"/><text x="380" y="638" ${FONT} font-size="52" font-weight="700" text-anchor="middle" fill="#2f4a3a">Order ahead</text>`
        : ''
    }
    <text x="120" y="760" ${FONT} font-size="32" fill="${ink}" opacity=".75">12 Mill Lane · Open daily from 7</text>`;
  return raster(svgDoc(W, H, body), 'png');
}

/** Four-page A5 brochure (PDF). */
export function brochurePdf() {
  const page = (n: number, title: string, lines: string[], fill = CREAM) =>
    `<rect width="1240" height="1754" fill="${fill}"/>
     <text x="120" y="260" ${FONT} font-size="96" font-weight="800" fill="${INK}">${title}</text>
     <rect x="120" y="300" width="200" height="10" fill="${CRUST}"/>
     ${lines.map((l, i) => `<text x="120" y="${470 + i * 110}" ${FONT} font-size="54" fill="${INK}">${l}</text>`).join('')}
     <text x="620" y="1650" ${FONT} font-size="36" text-anchor="middle" fill="${INK}" opacity=".6">${n}</text>`;
  const cover = `<rect width="1240" height="1754" fill="#2f4a3a"/>
    ${loaf(620, 900, 2.6)}
    <text x="620" y="320" ${FONT} font-size="100" font-weight="800" letter-spacing="14" text-anchor="middle" fill="${CREAM}">MEADOWLARK</text>
    <text x="620" y="410" ${FONT} font-size="50" letter-spacing="12" text-anchor="middle" fill="${CREAM}">BAKERY</text>
    <text x="620" y="1450" ${FONT} font-size="54" text-anchor="middle" fill="${CREAM}">Bread the slow way</text>`;
  return pages([
    cover,
    page(2, 'Our bread', ['Country sourdough', 'Seeded rye', 'Spelt and honey', 'Olive focaccia']),
    page(3, 'How we bake', [
      'Flour milled within 40 km',
      'Dough rests for 48 hours',
      'Baked before sunrise',
    ]),
    page(4, 'Visit us', ['12 Mill Lane', 'Open daily from 7', 'Order ahead online'], '#f3e3c3'),
  ]);
}
