// SPDX-License-Identifier: AGPL-3.0-only
// Test fixtures generated at run time, so the repository carries no binary sample files and
// every fixture is original work (REUSE.toml). Used by integration, fuzz and e2e tests.

export { makePdf, type PdfPage } from '../lib/pdf-writer.js';

/** An image with a gradient and a grid, so tiles and previews are visibly different. */
export async function makeImage(
  w: number,
  h: number,
  format: 'png' | 'jpeg' | 'webp' | 'tiff' | 'gif' | 'avif' = 'png',
): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1">
      <stop offset="0" stop-color="#204080"/><stop offset="1" stop-color="#e0a040"/></linearGradient>
      <pattern id="p" width="${Math.max(8, Math.round(w / 16))}" height="${Math.max(8, Math.round(h / 16))}" patternUnits="userSpaceOnUse">
      <path d="M0 0H${w}M0 0V${h}" stroke="#ffffff" stroke-width="2"/></pattern></defs>
    <rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" fill="url(#p)"/></svg>`;
  // Large canvases are built from raw pixels: rasterizing a huge SVG is slow and capped.
  if (w * h > 16e6) {
    const tile = await sharp(
      Buffer.from(svg.replace(`width="${w}" height="${h}"`, 'width="512" height="512"')),
    )
      .resize(512, 512)
      .raw()
      .toBuffer();
    const canvas = sharp({
      create: { width: w, height: h, channels: 3, background: '#406080' },
    }).composite([
      { input: tile, raw: { width: 512, height: 512, channels: 3 }, tile: true, top: 0, left: 0 },
    ]);
    return canvas[format]().toBuffer();
  }
  return sharp(Buffer.from(svg)).flatten({ background: '#ffffff' })[format]().toBuffer();
}

export const SAMPLE_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
  <script>alert(1)</script>
  <rect width="400" height="300" fill="#f0f0f0"/>
  <circle cx="200" cy="150" r="100" fill="#3050a0"/>
  <image href="http://example.invalid/x.png" width="10" height="10"/>
</svg>`;
