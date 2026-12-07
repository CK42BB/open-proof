// SPDX-License-Identifier: AGPL-3.0-only
// Raster images with sharp/libvips: an sRGB WebP preview (≤ 4,096 px), a thumbnail, and Deep
// Zoom tiles when the image is larger than the preview. Runs only inside a render worker.
// Page units are oriented source pixels, so annotations survive any rendition size.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { Format } from '../sniff.js';
import {
  RenderError,
  type Limits,
  type OutFile,
  type Progress,
  type RenderOutput,
} from '../types.js';
import { iccDescription } from './icc.js';

export const PREVIEW_MAX = 4096;
export const THUMB_MAX = 480;
export const TILE_SIZE = 256;

/** sharp's name for each format we feed it. A mismatch means the bytes lied. */
const SHARP_FORMAT: Partial<Record<Format, string[]>> = {
  png: ['png'],
  jpeg: ['jpeg'],
  gif: ['gif'],
  webp: ['webp'],
  tiff: ['tiff'],
  avif: ['heif'],
};

const COLOR_MODE: Record<string, string> = {
  srgb: 'RGB',
  rgb: 'RGB',
  rgb16: 'RGB',
  scrgb: 'RGB',
  cmyk: 'CMYK',
  'b-w': 'Gray',
  grey16: 'Gray',
  lab: 'Lab',
};

const BIT_DEPTH: Record<string, number> = {
  uchar: 8,
  char: 8,
  ushort: 16,
  short: 16,
  uint: 32,
  int: 32,
  float: 32,
  double: 64,
};

export function mapSharpError(err: unknown): RenderError {
  if (err instanceof RenderError) return err;
  const msg = (err as Error)?.message ?? '';
  if (/pixel limit/i.test(msg)) return new RenderError('too_many_pixels', {});
  return new RenderError('corrupt', { reason: msg.slice(0, 200) });
}

/**
 * Render a raster file. `expected` guards against libvips auto-detecting a different format
 * (for example SVG via librsvg) from bytes we sniffed as something else.
 */
export async function renderImage(
  src: string,
  expected: Format | 'raster',
  limits: Limits,
  outDir: string,
  progress: Progress,
): Promise<RenderOutput> {
  const maxPixels = limits.maxInputMp * 1e6;
  const opts = { limitInputPixels: maxPixels, failOn: 'error' as const, sequentialRead: true };
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
  try {
    meta = await sharp(src, { limitInputPixels: false }).metadata();
  } catch (err) {
    throw mapSharpError(err);
  }
  // 'raster' is our own intermediate: a PNG from the SVG renderer or a libvips file from PSD.
  const allowed = expected === 'raster' ? ['png', 'vips'] : SHARP_FORMAT[expected];
  if (!meta.format || !allowed?.includes(meta.format))
    throw new RenderError('corrupt', { reason: 'format mismatch' });
  if (!meta.width || !meta.height) throw new RenderError('corrupt', { reason: 'no dimensions' });

  // Only multi-page TIFFs are reviewed page by page; animated GIF/WebP show their first frame.
  const pageCount = meta.format === 'tiff' ? Math.min(meta.pages ?? 1, limits.maxPdfPages) : 1;
  const warnings: RenderOutput['meta']['warnings'] = [];
  if (meta.format === 'tiff' && (meta.pages ?? 1) > limits.maxPdfPages)
    warnings.push({
      code: 'too_many_pages',
      detail: { max: limits.maxPdfPages, total: meta.pages },
    });

  const files: OutFile[] = [];
  const pageSizes: Array<{ w: number; h: number }> = [];
  for (let page = 0; page < pageCount; page++) {
    const pageMeta =
      page === 0 ? meta : await sharp(src, { page, limitInputPixels: false }).metadata();
    const swap = (pageMeta.orientation ?? 1) >= 5;
    const w = swap ? pageMeta.height! : pageMeta.width!;
    const h = swap ? pageMeta.width! : pageMeta.height!;
    // Check before decoding: a header can claim 60,000 × 60,000 in a few bytes.
    if (w * h > maxPixels)
      throw new RenderError('too_many_pixels', {
        max: limits.maxInputMp,
        mp: Math.round((w * h) / 1e6),
      });
    pageSizes.push({ w, h });

    const dir = path.join(outDir, `p${page}`);
    await mkdir(dir, { recursive: true });
    const base = () =>
      sharp(src, { ...opts, page })
        .autoOrient()
        .toColourspace('srgb');
    try {
      const previewPath = path.join(dir, 'preview.webp');
      const lossless = w * h <= 1e6 && !!pageMeta.hasAlpha;
      const p = await base()
        .resize({
          width: PREVIEW_MAX,
          height: PREVIEW_MAX,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp(lossless ? { lossless: true } : { quality: 86 })
        .toFile(previewPath);
      files.push({
        kind: 'preview',
        page,
        path: `p${page}/preview.webp`,
        mime: 'image/webp',
        width: p.width,
        height: p.height,
      });
      progress((page + 0.4) / pageCount, 'preview');

      const t = await base()
        .resize({ width: THUMB_MAX, height: THUMB_MAX, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(path.join(dir, 'thumb.webp'));
      files.push({
        kind: 'thumb',
        page,
        path: `p${page}/thumb.webp`,
        mime: 'image/webp',
        width: t.width,
        height: t.height,
      });

      if (Math.max(w, h) > PREVIEW_MAX) {
        progress((page + 0.5) / pageCount, 'tiles');
        await base()
          .webp({ quality: 85 })
          .tile({ size: TILE_SIZE, overlap: 1, layout: 'dz' })
          .toFile(path.join(dir, 'image.dz'));
        files.push({
          kind: 'tiles',
          page,
          path: `p${page}/image.dzi`,
          mime: 'application/xml',
          width: w,
          height: h,
        });
      }
    } catch (err) {
      throw mapSharpError(err);
    }
    progress((page + 1) / pageCount, 'page');
  }

  const first = pageSizes[0]!;
  return {
    meta: {
      pageCount,
      width: first.w,
      height: first.h,
      colorMode: COLOR_MODE[meta.space ?? ''] ?? meta.space ?? null,
      iccProfileName: iccDescription(meta.icc),
      dpi: meta.density ? Math.round(meta.density) : null,
      bitDepth: BIT_DEPTH[meta.depth ?? ''] ?? null,
      pageSizes,
      warnings,
    },
    files,
  };
}

/**
 * A small JPEG of one of our own previews (approval certificates embed JPEG; previews are WebP).
 * Runs in the worker like every decode (ADR 0007).
 */
export async function renderJpegThumb(src: string, outDir: string): Promise<RenderOutput> {
  const out = path.join(outDir, 'thumb.jpg');
  const info = await sharp(src, { limitInputPixels: 64_000_000 })
    .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 82 })
    .toFile(out);
  return {
    meta: {
      pageCount: 1,
      width: info.width,
      height: info.height,
      colorMode: null,
      iccProfileName: null,
      dpi: null,
      bitDepth: null,
      pageSizes: [],
      warnings: [],
    },
    files: [
      {
        kind: 'thumb',
        page: 1,
        path: 'thumb.jpg',
        mime: 'image/jpeg',
        width: info.width,
        height: info.height,
      },
    ],
  };
}
