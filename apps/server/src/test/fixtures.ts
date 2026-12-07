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

/**
 * `makeImage` with a solid block painted over one area: two versions that differ in a known
 * place (Compare's difference view).
 */
export async function makeImageWithBlock(
  w: number,
  h: number,
  block: { x: number; y: number; w: number; h: number },
  format: 'png' | 'jpeg' = 'png',
): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const rect = `<svg xmlns="http://www.w3.org/2000/svg" width="${block.w}" height="${block.h}"><rect width="100%" height="100%" fill="#101010"/></svg>`;
  const out = sharp(await makeImage(w, h, 'png')).composite([
    { input: Buffer.from(rect), left: block.x, top: block.y },
  ]);
  return (format === 'png' ? out.png() : out.jpeg()).toBuffer();
}

export const SAMPLE_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
  <script>alert(1)</script>
  <rect width="400" height="300" fill="#f0f0f0"/>
  <circle cx="200" cy="150" r="100" fill="#3050a0"/>
  <image href="http://example.invalid/x.png" width="10" height="10"/>
</svg>`;

/**
 * A Photoshop document written with ag-psd: one layer, and the flattened composite unless
 * `composite` is false (what Photoshop writes without "Maximize Compatibility").
 */
export async function makePsd(
  opts: { w?: number; h?: number; composite?: boolean; psb?: boolean } = {},
): Promise<Buffer> {
  const { initializeCanvas, writePsdBuffer } = await import('ag-psd');
  initializeCanvas(
    () => {
      throw new Error('no canvas');
    },
    (width, height) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
  );
  const w = opts.w ?? 300;
  const h = opts.h ?? 200;
  const composite = opts.composite ?? true;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([200, 40, (i % w) % 256, 255], i * 4);
  const img = { width: w, height: h, data } as ImageData;
  return writePsdBuffer(
    {
      width: w,
      height: h,
      ...(composite ? { imageData: img } : {}),
      children: [{ name: 'Artwork', imageData: img }],
      imageResources: {
        versionInfo: {
          hasRealMergedData: composite,
          writerName: 'test',
          readerName: 'test',
          fileVersion: 1,
        },
      },
    },
    { psb: opts.psb },
  );
}
