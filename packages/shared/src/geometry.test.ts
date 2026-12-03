// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  clampPan,
  dziLevelFor,
  dziLevelSize,
  dziMaxLevel,
  dziVisibleTiles,
  fit,
  normToPage,
  pageToNorm,
  pageToScreen,
  pinFor,
  positionMayHaveChanged,
  positionOrder,
  screenToPage,
  Shape,
  shapeBounds,
  simplify,
  simplifyToBudget,
  strokePx,
  zoomAt,
  zoomTo,
} from './geometry.js';

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);

describe('viewport math', () => {
  const v = { zoom: 2, panX: 100, panY: -50 };

  it('round-trips page ↔ screen and page ↔ normalized', () => {
    const p = { x: 123.5, y: 77 };
    const back = screenToPage(v, pageToScreen(v, p));
    close(back.x, p.x);
    close(back.y, p.y);
    const page = { w: 7000, h: 5000 };
    const n = pageToNorm(normToPage({ x: 0.25, y: 0.9 }, page), page);
    close(n.x, 0.25);
    close(n.y, 0.9);
  });

  it('keeps the point under the cursor fixed while zooming', () => {
    const cursor = { x: 333, y: 222 };
    const before = screenToPage(v, cursor);
    const z = zoomAt(v, 1.7, cursor);
    const after = screenToPage(z, cursor);
    close(after.x, before.x);
    close(after.y, before.y);
    expect(zoomAt(v, 1e9, cursor).zoom).toBe(32);
    expect(zoomAt(v, 1e-9, cursor).zoom).toBe(0.01);
    close(zoomTo(v, 1, cursor).zoom, 1);
  });

  it('fits and centers the page', () => {
    const f = fit({ w: 1000, h: 500 }, { w: 1048, h: 1048 });
    close(f.zoom, 1);
    close(f.panX, 24);
    close(f.panY, (1048 - 500) / 2);
  });

  it('keeps part of the page on screen when panning', () => {
    const page = { w: 1000, h: 1000 };
    const view = { w: 800, h: 600 };
    const far = clampPan({ zoom: 1, panX: 5000, panY: -5000 }, page, view);
    expect(far.panX).toBe(800 - 200);
    expect(far.panY).toBe(150 - 1000);
    const ok = { zoom: 1, panX: -100, panY: -100 };
    expect(clampPan(ok, page, view)).toEqual(ok);
  });
});

describe('deep zoom', () => {
  it('computes levels like libvips', () => {
    expect(dziMaxLevel(7000, 5000)).toBe(13);
    expect(dziMaxLevel(1, 1)).toBe(0);
    expect(dziLevelSize(13, 7000, 5000)).toEqual({ w: 7000, h: 5000 });
    expect(dziLevelSize(12, 7000, 5000)).toEqual({ w: 3500, h: 2500 });
    expect(dziLevelSize(0, 7000, 5000)).toEqual({ w: 1, h: 1 });
  });

  it('picks the lowest level that covers the display', () => {
    expect(dziLevelFor(1, 1, 7000, 5000)).toBe(13);
    expect(dziLevelFor(4, 2, 7000, 5000)).toBe(13);
    expect(dziLevelFor(0.5, 1, 7000, 5000)).toBe(12);
    expect(dziLevelFor(0.5, 2, 7000, 5000)).toBe(13);
    expect(dziLevelFor(0.1, 1, 7000, 5000)).toBe(10);
  });

  it('lists the visible tiles, clamped to the grid', () => {
    const page = { w: 7000, h: 5000 };
    const all = dziVisibleTiles({ zoom: 0.1, panX: 0, panY: 0 }, { w: 2000, h: 2000 }, page, 13);
    expect(all).toMatchObject({ x0: 0, y0: 0, x1: 27, y1: 19, cols: 28, rows: 20 });
    const corner = dziVisibleTiles({ zoom: 1, panX: 0, panY: 0 }, { w: 512, h: 256 }, page, 13);
    expect(corner).toMatchObject({ x0: 0, y0: 0, x1: 2, y1: 1 });
    const ring = dziVisibleTiles(
      { zoom: 1, panX: -1024, panY: -1024 },
      { w: 256, h: 256 },
      page,
      13,
      256,
      1,
    );
    expect(ring).toMatchObject({ x0: 3, y0: 3, x1: 6, y1: 6 });
  });
});

describe('annotation shapes', () => {
  it('validate coordinates with a small overhang', () => {
    expect(
      Shape.safeParse({ type: 'rect', a: { x: -0.04, y: 0 }, b: { x: 1.04, y: 1 } }).success,
    ).toBe(true);
    expect(Shape.safeParse({ type: 'rect', a: { x: -0.2, y: 0 }, b: { x: 1, y: 1 } }).success).toBe(
      false,
    );
    expect(
      Shape.safeParse({ type: 'freehand', points: [{ x: 0, y: 0 }], widthRel: 0.003 }).success,
    ).toBe(false);
    expect(
      Shape.safeParse({
        type: 'freehand',
        points: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
        widthRel: 0.5,
      }).success,
    ).toBe(false);
  });

  it('places pins per shape type', () => {
    const at = { x: 0.5, y: 0.5 };
    expect(pinFor({ type: 'pin' }, at)).toEqual(at);
    expect(pinFor({ type: 'rect', a: { x: 0.6, y: 0.7 }, b: { x: 0.2, y: 0.3 } }, at)).toEqual({
      x: 0.2,
      y: 0.3,
    });
    expect(pinFor({ type: 'ellipse', a: { x: 0.1, y: 0.9 }, b: { x: 0.2, y: 0.3 } }, at)).toEqual({
      x: 0.1,
      y: 0.3,
    });
    expect(pinFor({ type: 'arrow', from: { x: 0.1, y: 0.2 }, to: at }, at)).toEqual({
      x: 0.1,
      y: 0.2,
    });
    expect(
      pinFor({ type: 'freehand', points: [{ x: 0.3, y: 0.4 }, at], widthRel: 0.003 }, at),
    ).toEqual({ x: 0.3, y: 0.4 });
    expect(
      pinFor(
        {
          type: 'highlight',
          rects: [{ a: { x: 0.5, y: 0.2 }, b: { x: 0.1, y: 0.25 } }],
          quote: 'x',
        },
        at,
      ),
    ).toEqual({ x: 0.1, y: 0.2 });
  });

  it('computes shape bounds', () => {
    const at = { x: 0.5, y: 0.5 };
    expect(shapeBounds({ type: 'pin' }, at)).toEqual({ x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.5 });
    expect(
      shapeBounds({ type: 'arrow', from: { x: 0.9, y: 0.1 }, to: { x: 0.2, y: 0.4 } }, at),
    ).toEqual({
      x0: 0.2,
      y0: 0.1,
      x1: 0.9,
      y1: 0.4,
    });
    expect(
      shapeBounds(
        {
          type: 'freehand',
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.3, y: 0.05 },
          ],
          widthRel: 0.003,
        },
        at,
      ).y0,
    ).toBe(0.05);
    expect(
      shapeBounds(
        { type: 'highlight', rects: [{ a: { x: 0.1, y: 0.1 }, b: { x: 0.2, y: 0.2 } }], quote: '' },
        at,
      ).x1,
    ).toBe(0.2);
    expect(shapeBounds({ type: 'rect', a: { x: 0.1, y: 0.1 }, b: { x: 0.2, y: 0.3 } }, at).y1).toBe(
      0.3,
    );
  });

  it('simplifies freehand strokes within the error bound', () => {
    const line = Array.from({ length: 1000 }, (_, i) => ({
      x: i / 999,
      y: 0.5 + (i % 2 ? 0.0001 : -0.0001),
    }));
    const out = simplify(line);
    expect(out.length).toBe(2);
    expect(simplify(line.slice(0, 2))).toHaveLength(2);
    const zigzag = Array.from({ length: 5000 }, (_, i) => ({ x: i / 4999, y: i % 2 ? 0.2 : 0.8 }));
    expect(simplifyToBudget(zigzag, 100).length).toBeLessThanOrEqual(100);
    const loop = [
      { x: 0.5, y: 0.5 },
      { x: 0.9, y: 0.9 },
      { x: 0.5, y: 0.5 },
    ];
    expect(simplify(loop)).toHaveLength(3);
  });

  it('clamps stroke widths on screen', () => {
    expect(strokePx(0.003, 1000, 0.01)).toBe(1.5);
    expect(strokePx(0.003, 1000, 100)).toBe(8);
    expect(strokePx(0.003, 1000, 1)).toBe(3);
  });

  it('orders by page, then y, then x', () => {
    const items = [
      { page: 1, at: { x: 0, y: 0 } },
      { page: 0, at: { x: 0.9, y: 0.5 } },
      { page: 0, at: { x: 0.1, y: 0.5 } },
      { page: 0, at: { x: 0.5, y: 0.1 } },
    ];
    expect(items.sort(positionOrder).map((i) => `${i.page}:${i.at.x}`)).toEqual([
      '0:0.5',
      '0:0.1',
      '0:0.9',
      '1:0',
    ]);
  });
});

describe('carry-forward classification', () => {
  const a4 = { w: 595, h: 842 };
  it('flags missing pages and aspect changes over 1%', () => {
    expect(positionMayHaveChanged(0, [a4], [a4])).toBe(false);
    expect(positionMayHaveChanged(0, [a4], [{ w: 1190, h: 1684 }])).toBe(false);
    expect(positionMayHaveChanged(0, [a4], [{ w: 612, h: 792 }])).toBe(true);
    expect(positionMayHaveChanged(1, [a4, a4], [a4])).toBe(true);
    expect(positionMayHaveChanged(0, [a4], [{ w: 600, h: 842 }])).toBe(false);
  });
});
