// SPDX-License-Identifier: AGPL-3.0-only
// PDF and .ai (PDF-compatible) files with pdf.js: page count and sizes (points,
// honouring /Rotate), a thumbnail and a raster preview per page, and the text layer for search,
// highlight comments and text diff. The viewer renders vectors with the same pdf.js release.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  RenderError,
  type Limits,
  type OutFile,
  type Progress,
  type RenderOutput,
} from '../types.js';

const require = createRequire(import.meta.url);
const PDFJS_ROOT = path.dirname(require.resolve('pdfjs-dist/package.json'));

export const PDF_THUMB = 320;
export const PDF_PREVIEW = 2048;

export interface TextItem {
  str: string;
  /** pdf.js transform [a, b, c, d, e, f] in PDF user space. */
  t: number[];
  w: number;
  h: number;
}

export async function renderPdf(
  src: string,
  limits: Limits,
  outDir: string,
  progress: Progress,
): Promise<RenderOutput> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  const data = new Uint8Array(await readFile(src));
  const task = pdfjs.getDocument({
    data,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: false,
    maxImageSize: limits.maxInputMp * 1e6,
    standardFontDataUrl: PDFJS_ROOT + '/standard_fonts/',
    cMapUrl: PDFJS_ROOT + '/cmaps/',
    cMapPacked: true,
    wasmUrl: PDFJS_ROOT + '/wasm/',
    verbosity: 0,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (err) {
      const name = (err as Error)?.name;
      if (name === 'PasswordException') throw new RenderError('pdf_encrypted');
      throw new RenderError('corrupt', { reason: String((err as Error)?.message).slice(0, 200) });
    }
    const total = doc.numPages;
    if (!total) throw new RenderError('corrupt', { reason: 'no pages' });
    const pageCount = Math.min(total, limits.maxPdfPages);
    const warnings: RenderOutput['meta']['warnings'] = [];
    if (total > pageCount)
      warnings.push({ code: 'too_many_pages', detail: { max: pageCount, total } });

    const files: OutFile[] = [];
    const pageSizes: Array<{ w: number; h: number }> = [];
    for (let i = 0; i < pageCount; i++) {
      const dir = path.join(outDir, `p${i}`);
      await mkdir(dir, { recursive: true });
      let page;
      try {
        page = await doc.getPage(i + 1);
      } catch (err) {
        throw new RenderError('corrupt', {
          reason: `page ${i + 1}: ${String((err as Error)?.message).slice(0, 160)}`,
        });
      }
      const vp = page.getViewport({ scale: 1 });
      const w = vp.width;
      const h = vp.height;
      if (!(w > 0 && h > 0) || w > 200_000 || h > 200_000)
        throw new RenderError('corrupt', { reason: `page ${i + 1} has an invalid size` });
      pageSizes.push({ w: round2(w), h: round2(h) });

      for (const [kind, max, quality] of [
        ['thumb', PDF_THUMB, 80],
        ['preview', PDF_PREVIEW, 86],
      ] as const) {
        const scale = max / Math.max(w, h);
        const v = page.getViewport({ scale });
        const canvas = createCanvas(
          Math.max(1, Math.ceil(v.width)),
          Math.max(1, Math.ceil(v.height)),
        );
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        try {
          await page.render({
            canvas: canvas as unknown as HTMLCanvasElement,
            canvasContext: ctx as unknown as CanvasRenderingContext2D,
            viewport: v,
          }).promise;
        } catch (err) {
          throw new RenderError('corrupt', {
            reason: `page ${i + 1}: ${String((err as Error)?.message).slice(0, 160)}`,
          });
        }
        const file = `p${i}/${kind}.webp`;
        await writeFile(path.join(outDir, file), await canvas.encode('webp', quality));
        files.push({
          kind,
          page: i,
          path: file,
          mime: 'image/webp',
          width: canvas.width,
          height: canvas.height,
        });
      }

      try {
        const tc = await page.getTextContent();
        const items: TextItem[] = [];
        for (const it of tc.items as Array<
          Partial<{ str: string; transform: number[]; width: number; height: number }>
        >) {
          if (typeof it.str !== 'string' || !it.str) continue;
          items.push({
            str: it.str,
            t: (it.transform ?? []).map(round2),
            w: round2(it.width ?? 0),
            h: round2(it.height ?? 0),
          });
        }
        const file = `p${i}/text.json`;
        // The viewport transform maps PDF user space to page units (top-left origin, rotated).
        await writeFile(
          path.join(outDir, file),
          JSON.stringify({ w, h, viewport: vp.transform.map(round2), items }),
        );
        files.push({ kind: 'text_layer', page: i, path: file, mime: 'application/json' });
      } catch {
        // A page without extractable text is fine.
      }
      page.cleanup();
      progress((i + 1) / pageCount, 'page');
    }
    const first = pageSizes[0]!;
    return {
      meta: {
        pageCount,
        width: Math.round(first.w),
        height: Math.round(first.h),
        colorMode: null,
        iccProfileName: null,
        dpi: null,
        bitDepth: null,
        pageSizes,
        warnings,
      },
      files,
    };
  } finally {
    await task.destroy().catch(() => {});
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;
