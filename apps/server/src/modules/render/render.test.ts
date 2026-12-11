// SPDX-License-Identifier: AGPL-3.0-only
// Renderers, run the way production runs them: in an isolated child process.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { makeImage, makePdf, makePsd, SAMPLE_SVG } from '../../test/fixtures.js';
import { iccDescription } from './renderers/icc.js';
import { sanitizeSvg } from './renderers/svg.js';
import { runIsolated } from './runner.js';
import { classify } from './sniff.js';
import { RenderError, type WorkerJob } from './types.js';

const root = mkdtempSync(path.join(tmpdir(), 'oproof-render-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const limits = { maxInputMp: 268, maxPdfPages: 500 };
let n = 0;

async function render(
  name: string,
  bytes: Buffer,
  opts: Partial<WorkerJob['limits']> & { timeoutS?: number } = {},
) {
  const dir = path.join(root, `job${++n}`);
  const src = path.join(root, `src${n}-${name}`);
  writeFileSync(src, bytes);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir);
  const c = classify(bytes.subarray(0, 4096), name);
  if (!c.ok) throw new RenderError(c.code);
  const progress: number[] = [];
  const out = await runIsolated(
    { renderer: c.renderer, format: c.format, src, outDir: dir, limits: { ...limits, ...opts } },
    { timeoutS: opts.timeoutS ?? 60, memoryMb: 1024 },
    (p) => progress.push(p),
  );
  return { out, dir, progress };
}

const failsWith = async (p: Promise<unknown>, code: string) => {
  await expect(p).rejects.toMatchObject({ code });
};

describe('image renderer', () => {
  it('makes a preview and thumbnail, without tiles for small images', async () => {
    const { out } = await render('a.png', await makeImage(1200, 800));
    expect(out.meta).toMatchObject({
      pageCount: 1,
      width: 1200,
      height: 800,
      colorMode: 'RGB',
      bitDepth: 8,
    });
    expect(out.meta.pageSizes).toEqual([{ w: 1200, h: 800 }]);
    expect(out.files.map((f) => f.kind).sort()).toEqual(['preview', 'thumb']);
  });

  it('tiles large images in Deep Zoom layout', async () => {
    const { out, dir } = await render('big.jpg', await makeImage(6000, 4000, 'jpeg'));
    const tiles = out.files.find((f) => f.kind === 'tiles')!;
    expect(tiles.path).toBe('p0/image.dzi');
    const dzi = readFileSync(path.join(dir, tiles.path), 'utf8');
    expect(dzi).toMatch(/TileSize="256"/);
    expect(dzi).toMatch(/Width="6000"/);
    expect(readFileSync(path.join(dir, 'p0/image_files/13/0_0.webp')).length).toBeGreaterThan(0);
    const preview = out.files.find((f) => f.kind === 'preview')!;
    expect(preview.width).toBe(4096);
  });

  it('applies EXIF orientation to the page size', async () => {
    const sharp = (await import('sharp')).default;
    const rotated = await sharp(await makeImage(300, 200, 'jpeg'))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const { out } = await render('r.jpg', rotated);
    expect(out.meta.pageSizes).toEqual([{ w: 200, h: 300 }]);
  });

  it('refuses images over the pixel limit before decoding', async () => {
    await failsWith(
      render('huge.png', await makeImage(2000, 2000), { maxInputMp: 1 }),
      'too_many_pixels',
    );
  });

  it('reports damaged files', async () => {
    const png = await makeImage(400, 300);
    await failsWith(render('cut.png', png.subarray(0, 200)), 'corrupt');
  });
});

describe('svg renderer', () => {
  it('rasterizes at 2× without scripts or external references', async () => {
    const { out } = await render('logo.svg', Buffer.from(SAMPLE_SVG));
    expect(out.meta).toMatchObject({ width: 400, height: 300, colorMode: 'RGB' });
    expect(out.meta.pageSizes).toEqual([{ w: 800, h: 600 }]);
  });

  it('strips active content and file references', () => {
    const s = sanitizeSvg(
      '<svg><script>x</script><foreignObject><p/></foreignObject><image href="/etc/hosts"/><image xlink:href=\'file:///x\'/><use href="#a"/><image href="data:image/png;base64,AA"/><rect style="fill:url(/x.svg#a)"/></svg>',
    );
    expect(s).not.toMatch(/script|foreignObject|etc\/hosts|file:/);
    expect(s).toContain('href="#a"');
    expect(s).toContain('data:image/png');
  });

  it('leaves no script tags behind, however they are split or spaced', () => {
    for (const evil of [
      '<scr<script>x</script>ipt>alert(1)</script>',
      '<script>a</script\t\n bar>',
      '<SCRIPT src=x>',
      '<script/>',
      '<foreignObject><foreignObject>x</foreignObject></foreignObject>',
      '<scr<foreignObject/>ipt>',
    ])
      expect(sanitizeSvg(`<svg>${evil}<rect/></svg>`)).not.toMatch(
        /<\/?\s*(script|foreignObject)/i,
      );
  });

  it('rejects broken SVG', async () => {
    await failsWith(
      render('bad.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10"><g>')),
      'corrupt',
    );
  });
});

describe('pdf renderer', () => {
  it('extracts page sizes (with /Rotate), thumbnails, previews and text', async () => {
    const { out, dir, progress } = await render(
      'deck.pdf',
      makePdf([
        { text: 'Hello proof' },
        { w: 400, h: 300, text: 'Second', rotate: 90 },
        { w: 595, h: 842 },
      ]),
    );
    expect(out.meta.pageCount).toBe(3);
    expect(out.meta.pageSizes).toEqual([
      { w: 612, h: 792 },
      { w: 300, h: 400 },
      { w: 595, h: 842 },
    ]);
    expect(out.files.filter((f) => f.kind === 'thumb')).toHaveLength(3);
    const text = JSON.parse(readFileSync(path.join(dir, 'p0/text.json'), 'utf8'));
    expect(text.items[0].str).toBe('Hello proof');
    expect(progress.at(-1)).toBe(1);
  });

  it('opens .ai files saved with PDF compatibility', async () => {
    const { out } = await render('logo.ai', makePdf(1));
    expect(out.meta.pageCount).toBe(1);
  });

  it('prepares only the first pages of very long documents', async () => {
    const { out } = await render('long.pdf', makePdf(5), { maxPdfPages: 2 });
    expect(out.meta.pageCount).toBe(2);
    expect(out.meta.warnings).toEqual([{ code: 'too_many_pages', detail: { max: 2, total: 5 } }]);
  });

  it('explains password-protected PDFs', async () => {
    await failsWith(render('locked.pdf', makePdf(1, { encrypt: true })), 'pdf_encrypted');
  });

  it('reports damaged PDFs', async () => {
    await failsWith(
      render('junk.pdf', Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF')),
      'corrupt',
    );
  });
});

describe('psd renderer', () => {
  const psd = makePsd;

  it('renders the flattened composite through the image pipeline', async () => {
    const { out } = await render('art.psd', await psd({ composite: true }));
    expect(out.meta).toMatchObject({ pageCount: 1, width: 300, height: 200, colorMode: 'RGB' });
    expect(out.files.map((f) => f.kind).sort()).toEqual(['preview', 'thumb']);
  });

  it('reads large-document (.psb) files too', async () => {
    const { out } = await render('art.psb', await psd({ composite: true, psb: true }));
    expect(out.meta.pageSizes).toEqual([{ w: 300, h: 200 }]);
  });

  it('explains files saved without Maximize Compatibility', async () => {
    await failsWith(render('nocomp.psd', await psd({ composite: false })), 'psd_no_composite');
  });

  it('checks the pixel limit from the header before decoding', async () => {
    const bytes = await psd({ composite: true });
    // Claim 60,000 × 60,000 in the header.
    bytes.writeUInt32BE(60_000, 14);
    bytes.writeUInt32BE(60_000, 18);
    await failsWith(render('huge.psd', bytes), 'too_many_pixels');
  });

  it('reports damaged files', async () => {
    const bytes = await psd({ composite: true });
    await failsWith(render('cut.psd', bytes.subarray(0, 60)), 'corrupt');
  });
});

describe('isolation', () => {
  it('kills a job that runs past the time limit', async () => {
    const started = Date.now();
    await failsWith(
      render('slow.jpg', await makeImage(8000, 6000, 'jpeg'), { timeoutS: 1 } as never),
      'timeout',
    );
    // Well under the 20 s default limit; generous because making the 48 MP test image
    // alone takes seconds on a busy CI runner (it took 5.5 s once).
    expect(Date.now() - started).toBeLessThan(12_000);
  });
});

describe('icc', () => {
  it('reads v2 desc tags and ignores junk', () => {
    const tag = Buffer.alloc(12 + 9);
    tag.write('desc', 0, 'latin1');
    tag.writeUInt32BE(9, 8);
    tag.write('sRGB test', 12, 'latin1');
    const icc = Buffer.alloc(132 + 12 + tag.length);
    icc.writeUInt32BE(1, 128);
    icc.write('desc', 132, 'latin1');
    icc.writeUInt32BE(144, 136);
    icc.writeUInt32BE(tag.length, 140);
    tag.copy(icc, 144);
    expect(iccDescription(icc)).toBe('sRGB test');
    expect(iccDescription(Buffer.alloc(10))).toBeNull();
    expect(iccDescription(undefined)).toBeNull();
    const bad = Buffer.from(icc);
    bad.writeUInt32BE(99999, 136);
    expect(iccDescription(bad)).toBeNull();
  });
});
