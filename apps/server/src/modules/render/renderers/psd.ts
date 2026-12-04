// SPDX-License-Identifier: AGPL-3.0-only
// Photoshop documents (.psd, .psb), PRD F-5. `ag-psd` (MIT) reads the flattened composite that
// Photoshop stores when "Maximize Compatibility" is on; layers are never decoded here. The
// composite then goes through the image pipeline, so previews, tiles and page units match any
// other raster. Runs only inside a render worker (ADR 0007).
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { Format } from '../sniff.js';
import { RenderError, type Limits, type Progress, type RenderOutput } from '../types.js';
import { iccDescription } from './icc.js';
import { renderImage } from './image.js';

/** PSD header color modes (Adobe file format specification, "File Header Section"). */
const COLOR_MODES: Record<number, string> = {
  0: 'Bitmap',
  1: 'Gray',
  2: 'Indexed',
  3: 'RGB',
  4: 'CMYK',
  7: 'Multichannel',
  8: 'Duotone',
  9: 'Lab',
};

interface Header {
  version: number;
  channels: number;
  width: number;
  height: number;
  depth: number;
  colorMode: number;
}

export function readPsdHeader(b: Buffer): Header {
  if (b.length < 26 || b.toString('latin1', 0, 4) !== '8BPS')
    throw new RenderError('corrupt', { reason: 'not a PSD file' });
  return {
    version: b.readUInt16BE(4),
    channels: b.readUInt16BE(12),
    height: b.readUInt32BE(14),
    width: b.readUInt32BE(18),
    depth: b.readUInt16BE(22),
    colorMode: b.readUInt16BE(24),
  };
}

export async function renderPsd(
  src: string,
  format: Format,
  limits: Limits,
  outDir: string,
  progress: Progress,
): Promise<RenderOutput> {
  const buf = await readFile(src);
  const head = readPsdHeader(buf);
  if (head.version !== (format === 'psb' ? 2 : 1))
    throw new RenderError('corrupt', { reason: 'version mismatch' });
  if (!head.width || !head.height) throw new RenderError('corrupt', { reason: 'no dimensions' });
  // Check before decoding: the header can claim 300,000 × 300,000 in a few bytes.
  const maxPixels = limits.maxInputMp * 1e6;
  if (head.width * head.height > maxPixels)
    throw new RenderError('too_many_pixels', {
      max: limits.maxInputMp,
      mp: Math.round((head.width * head.height) / 1e6),
    });

  const agpsd = await import('ag-psd');
  // No canvas in a worker: ag-psd allocates plain pixel buffers instead.
  agpsd.initializeCanvas(
    () => {
      throw new RenderError('corrupt', { reason: 'needs a canvas' });
    },
    (width, height) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
  );
  progress(0.05, 'composite');
  let psd: ReturnType<typeof agpsd.readPsd>;
  try {
    psd = agpsd.readPsd(buf, {
      skipLayerImageData: true,
      skipThumbnail: true,
      skipLinkedFilesData: true,
      useImageData: true,
      totalMemoryLimit: Math.max(64e6, maxPixels * 4 * 4),
    });
  } catch (err) {
    if (err instanceof RenderError) throw err;
    throw new RenderError('corrupt', { reason: String((err as Error)?.message).slice(0, 200) });
  }
  // Saved without "Maximize Compatibility": the stored composite is blank, not the artwork.
  if (psd.imageResources?.versionInfo?.hasRealMergedData === false || !psd.imageData)
    throw new RenderError('psd_no_composite');

  const { width, height, data } = psd.imageData;
  const channels = data.length / (width * height);
  if (!Number.isInteger(channels) || channels < 1 || channels > 4)
    throw new RenderError('corrupt', { reason: 'unexpected composite layout' });
  // 8- and 16-bit composites go to libvips as they are (sharp infers the depth from the array);
  // 32-bit documents hold linear 0–1 floats, clamped to 8 bits for the preview.
  let raw: Uint8Array | Uint16Array;
  if (data instanceof Float32Array) {
    raw = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++)
      raw[i] = Math.round(Math.min(1, Math.max(0, data[i]!)) * 255);
  } else raw = data as Uint8Array | Uint16Array;
  progress(0.2, 'composite');

  // Hand the composite to the image pipeline as a lossless libvips file inside the job folder.
  const tmp = path.join(outDir, 'composite.v');
  try {
    await sharp(raw, {
      raw: { width, height, channels: channels as 1 | 2 | 3 | 4 },
      limitInputPixels: maxPixels,
    }).toFile(tmp);
    const out = await renderImage(tmp, 'raster', limits, outDir, (p, stage) =>
      progress(0.2 + p * 0.8, stage),
    );
    out.meta.colorMode = COLOR_MODES[head.colorMode] ?? out.meta.colorMode;
    out.meta.bitDepth = head.depth;
    out.meta.iccProfileName = psd.imageResources?.iccProfile
      ? iccDescription(Buffer.from(psd.imageResources.iccProfile))
      : null;
    return out;
  } finally {
    await rm(tmp, { force: true });
  }
}
