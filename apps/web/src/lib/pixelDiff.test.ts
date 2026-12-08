// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  changedShare,
  clusterCells,
  diffSize,
  findRegions,
  heatmap,
  positionOf,
  prepare,
  runDiff,
  thresholdFor,
} from './pixelDiff';

/** Parse a hand-drawn grid ('#' set, '.' clear). */
function grid(rows: string[]) {
  const cols = rows[0]!.length;
  const g = new Uint8Array(cols * rows.length);
  rows.forEach((r, y) => [...r].forEach((c, x) => (g[y * cols + x] = c === '#' ? 1 : 0)));
  return { g, cols, rows: rows.length };
}

/** A solid RGBA image with optional filled rectangles. */
function image(
  w: number,
  h: number,
  fill: [number, number, number],
  rects: Array<{ x: number; y: number; w: number; h: number; c: [number, number, number] }> = [],
) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const r = rects.find((q) => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h);
      px.set([...(r ? r.c : fill), 255], (y * w + x) * 4);
    }
  return px;
}

describe('clusterCells', () => {
  it('finds nothing in an empty grid', () => {
    const { g, cols, rows } = grid(['....', '....']);
    expect(clusterCells(g, cols, rows)).toEqual([]);
  });

  it('separates distant blobs and joins diagonal neighbours', () => {
    const { g, cols, rows } = grid([
      '##....', //
      '.#...#',
      '..#..#',
      '......',
    ]);
    const c = clusterCells(g, cols, rows);
    expect(c).toEqual([
      [0, 1, 7, 14],
      [11, 17],
    ]);
  });

  it('keeps cells that only touch across the edge apart', () => {
    const { g, cols, rows } = grid(['#..#']);
    expect(clusterCells(g, cols, rows)).toHaveLength(2);
  });
});

describe('findRegions', () => {
  it('returns the bounds of each changed area in reading order', () => {
    const w = 100;
    const h = 100;
    const a = image(w, h, [255, 255, 255]);
    const b = image(
      w,
      h,
      [255, 255, 255],
      [
        { x: 60, y: 70, w: 20, h: 10, c: [0, 0, 0] },
        { x: 10, y: 30, w: 10, h: 10, c: [200, 0, 0] },
      ],
    );
    const { delta } = prepare(a, b, b, w, h);
    const { regions, more } = findRegions(delta, w, h, thresholdFor(90), { cell: 8 });
    expect(more).toBe(0);
    // The 3 × 3 blur widens each block by one pixel on every side.
    expect(regions.map((r) => [r.x, r.y, r.w, r.h].map((v) => Math.round(v * 100)))).toEqual([
      [9, 29, 12, 12],
      [59, 69, 22, 12],
    ]);
    expect(regions.map((r) => r.pixels)).toEqual([144, 264]);
    expect(positionOf(regions[0]!)).toBe('left');
    expect(positionOf(regions[1]!)).toBe('bottom-right');
  });

  it('ignores changes below the threshold', () => {
    const a = image(20, 20, [100, 100, 100]);
    const b = image(20, 20, [100, 100, 100], [{ x: 0, y: 0, w: 5, h: 5, c: [110, 100, 100] }]);
    const { delta } = prepare(a, b, b, 20, 20);
    expect(findRegions(delta, 20, 20, thresholdFor(90)).regions).toEqual([]);
    expect(findRegions(delta, 20, 20, thresholdFor(100)).regions).toHaveLength(1);
  });

  it('ignores scattered compression noise', () => {
    // A ±30 checkerboard around mid-gray, as lossy previews leave along edges, against flat gray.
    const w = 40;
    const h = 40;
    const a = image(w, h, [128, 128, 128]);
    const b = image(w, h, [128, 128, 128]);
    for (let i = 0; i < w * h; i++) {
      const v = ((i % w) + Math.floor(i / w)) % 2 ? 158 : 98;
      b.set([v, v, v], i * 4);
    }
    const { delta } = prepare(a, b, b, w, h);
    expect(Math.max(...delta)).toBeLessThan(thresholdFor(90));
    expect(findRegions(delta, w, h, thresholdFor(90)).regions).toEqual([]);
  });

  it('leaves out specks of a pixel or two', () => {
    const delta = new Uint8Array(20 * 20);
    delta[0] = 255;
    delta[210] = 255;
    delta[211] = 255;
    expect(findRegions(delta, 20, 20, 0).regions).toEqual([]);
    expect(findRegions(delta, 20, 20, 0, { minPixels: 2 }).regions).toHaveLength(1);
  });

  it('keeps the largest areas past the cap', () => {
    // Isolated changed pixels two cells apart, plus one big block.
    const w = 30;
    const h = 30;
    const delta = new Uint8Array(w * h);
    for (let y = 1; y < 12; y += 6) for (let x = 1; x < 30; x += 6) delta[y * w + x] = 255;
    for (let y = 20; y < 30; y++) for (let x = 0; x < 10; x++) delta[y * w + x] = 255;
    const { regions, more } = findRegions(delta, w, h, 0, {
      cell: 3,
      maxRegions: 5,
      minPixels: 1,
    });
    expect(regions).toHaveLength(5);
    expect(more).toBeGreaterThan(0);
    expect(regions.some((r) => r.pixels === 100)).toBe(true);
  });
});

describe('heatmap', () => {
  it('paints changed pixels in the highlight color and dims the rest', () => {
    const delta = Uint8Array.from([0, 200]);
    const gray = Uint8Array.from([255, 0]);
    const { pixels, changed } = heatmap(delta, gray, 25, [10, 20, 30]);
    expect(changed).toBe(1);
    expect([...pixels.slice(0, 4)]).toEqual([121, 121, 121, 255]);
    expect([...pixels.slice(4, 8)]).toEqual([10, 20, 30, 255]);
  });

  it('runs the whole pass', () => {
    const a = image(10, 10, [0, 0, 0]);
    const b = image(10, 10, [0, 0, 0], [{ x: 0, y: 0, w: 1, h: 3, c: [255, 255, 255] }]);
    const { delta, gray } = prepare(a, b, b, 10, 10);
    const r = runDiff(delta, gray, 10, 10, 25, [255, 0, 0]);
    expect(r.changed).toBeGreaterThanOrEqual(3);
    expect(r.total).toBe(100);
    expect(r.regions).toHaveLength(1);
  });
});

describe('helpers', () => {
  it('maps sensitivity to a threshold', () => {
    expect(thresholdFor(100)).toBe(0);
    expect(thresholdFor(0)).toBe(255);
    expect(thresholdFor(90)).toBe(26);
    expect(thresholdFor(150)).toBe(0);
  });

  it('caps the working size', () => {
    expect(diffSize(4096, 2048)).toEqual({ w: 2048, h: 1024 });
    expect(diffSize(800, 600)).toEqual({ w: 800, h: 600 });
  });

  it('summarizes the share of changed pixels', () => {
    expect(changedShare(0, 100)).toEqual({ kind: 'none', percent: 0 });
    expect(changedShare(5, 1000).kind).toBe('tiny');
    expect(changedShare(32, 1000)).toEqual({ kind: 'some', percent: 3 });
  });
});
