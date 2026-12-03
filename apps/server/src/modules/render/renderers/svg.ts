// SPDX-License-Identifier: AGPL-3.0-only
// SVG is rasterized with resvg (no scripting, no network) and then follows the image path.
// The original SVG is never served inline from the app origin (PRD F-2).
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { RenderError, type Limits, type Progress, type RenderOutput } from '../types.js';
import { renderImage } from './image.js';

const MAX_EDGE = 8192;

/**
 * Defence in depth before parsing: remove scripts and foreignObject, and drop every reference
 * that isn't an in-document fragment or a data: URI, so a file can't pull other files from disk.
 * resvg never runs scripts and the result is never served as markup; this only narrows what the
 * parser sees. Removal repeats until nothing changes, so nested or split tags can't reassemble.
 */
const STRIP = [
  /<(script|foreignObject)\b[\s\S]*?<\/\1\b[^>]*>/gi, // element with its content
  /<\/?(?:script|foreignObject)\b[^>]*>?/gi, // any leftover open, close or self-closing tag
  /((?:xlink:)?href|src)\s*=\s*(["'])(?!\s*(?:#|data:image\/))[^"']*\2/gi,
  /url\(\s*(["']?)(?!\s*#)[^)]*\1\s*\)/gi,
  /@import[^;]*;?/gi,
] as const;
const REPLACE = ['', '', '$1=""', 'none', ''] as const;

export function sanitizeSvg(svg: string): string {
  let out = svg;
  for (let prev = ''; prev !== out;) {
    prev = out;
    STRIP.forEach((re, i) => (out = out.replace(re, REPLACE[i]!)));
  }
  return out;
}

export async function renderSvg(
  src: string,
  limits: Limits,
  outDir: string,
  progress: Progress,
): Promise<RenderOutput> {
  let text: string;
  let intrinsic: { w: number; h: number };
  let png: Buffer;
  try {
    text = sanitizeSvg(await readFile(src, 'utf8'));
    const probe = new Resvg(text, { font: { loadSystemFonts: false } });
    intrinsic = { w: probe.width, h: probe.height };
    if (!(intrinsic.w > 0 && intrinsic.h > 0))
      throw new RenderError('corrupt', { reason: 'no size' });
    // 2× the intrinsic size, capped by edge and by the pixel limit.
    let target = Math.min(2 * intrinsic.w, MAX_EDGE, (MAX_EDGE * intrinsic.w) / intrinsic.h);
    const maxPixels = limits.maxInputMp * 1e6;
    const targetH = (target * intrinsic.h) / intrinsic.w;
    if (target * targetH > maxPixels) target = Math.sqrt((maxPixels * intrinsic.w) / intrinsic.h);
    target = Math.max(1, Math.floor(target));
    progress(0.1, 'rasterize');
    const r = new Resvg(text, {
      fitTo: { mode: 'width', value: target },
      font: { loadSystemFonts: true },
      shapeRendering: 2,
      textRendering: 1,
      imageRendering: 0,
    });
    png = r.render().asPng();
  } catch (err) {
    if (err instanceof RenderError) throw err;
    throw new RenderError('corrupt', {
      reason: String((err as Error).message ?? err).slice(0, 200),
    });
  }
  const raster = path.join(outDir, 'raster.png');
  await writeFile(raster, png);
  const out = await renderImage(raster, 'raster', limits, outDir, (p, s) =>
    progress(0.2 + p * 0.8, s),
  );
  // Report the drawing's own size; page units stay the raster's pixels.
  out.meta.width = Math.round(intrinsic.w);
  out.meta.height = Math.round(intrinsic.h);
  out.meta.colorMode = 'RGB';
  out.meta.dpi = null;
  return out;
}
