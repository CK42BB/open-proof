// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { Shape } from '@opensuite/proof-shared';
import {
  begin,
  crosshairEnter,
  crosshairMove,
  crosshairPreview,
  crosshairStart,
  extend,
  finish,
} from './tools';

describe('drawing tools', () => {
  it('turns a click into a pin', () => {
    expect(finish(2, { x: 0.3, y: 0.4 }, begin('pin', { x: 0.3, y: 0.4 }))).toEqual({
      page: 2,
      at: { x: 0.3, y: 0.4 },
      shape: null,
    });
    const tiny = extend(begin('rect', { x: 0.3, y: 0.4 })!, { x: 0.301, y: 0.401 });
    expect(finish(0, { x: 0.3, y: 0.4 }, tiny).shape).toBeNull();
  });

  it('normalizes rectangles and pins them at the top-left', () => {
    const r = extend(begin('rect', { x: 0.6, y: 0.7 })!, { x: 0.2, y: 0.3 });
    const d = finish(0, { x: 0.6, y: 0.7 }, r);
    expect(d.shape).toEqual({ type: 'rect', a: { x: 0.2, y: 0.3 }, b: { x: 0.6, y: 0.7 } });
    expect(d.at).toEqual({ x: 0.2, y: 0.3 });
    expect(Shape.safeParse(d.shape).success).toBe(true);
  });

  it('pins arrows at the tail and clamps to the overhang', () => {
    const a = extend(begin('arrow', { x: 0.1, y: 0.1 })!, { x: 2, y: -1 });
    const d = finish(0, { x: 0.1, y: 0.1 }, a);
    expect(d.at).toEqual({ x: 0.1, y: 0.1 });
    expect(d.shape).toMatchObject({ to: { x: 1.05, y: -0.05 } });
  });

  it('simplifies freehand strokes into valid shapes', () => {
    let s = begin('draw', { x: 0, y: 0.5 })!;
    for (let i = 1; i <= 3000; i++) s = extend(s, { x: i / 3000, y: 0.5 + Math.sin(i / 50) * 0.1 });
    const d = finish(0, { x: 0, y: 0.5 }, s);
    expect(d.shape?.type).toBe('freehand');
    expect(Shape.safeParse(d.shape).success).toBe(true);
    if (d.shape?.type === 'freehand') expect(d.shape.points.length).toBeLessThan(3000);
  });
});

describe('keyboard crosshair', () => {
  it('moves in 1% and 10% steps, inside the page', () => {
    let c = crosshairStart();
    c = crosshairMove(c, 1, 0, false);
    c = crosshairMove(c, 0, -1, true);
    expect(c.pos.x).toBeCloseTo(0.51);
    expect(c.pos.y).toBeCloseTo(0.4);
    for (let i = 0; i < 20; i++) c = crosshairMove(c, 1, 1, true);
    expect(c.pos).toEqual({ x: 1, y: 1 });
  });

  it('places a pin with one Enter', () => {
    const r = crosshairEnter(crosshairStart(), 'pin', 3);
    expect(r).toEqual({ crosshair: null, draft: { page: 3, at: { x: 0.5, y: 0.5 }, shape: null } });
  });

  it('places a rectangle with two Enters', () => {
    let c = crosshairStart();
    const first = crosshairEnter(c, 'rect', 0);
    expect(first.draft).toBeNull();
    c = crosshairMove(first.crosshair!, 1, 1, true);
    expect(crosshairPreview(c, 'rect')).toMatchObject({ type: 'rect' });
    const second = crosshairEnter(c, 'rect', 0);
    expect(second.draft?.shape).toEqual({
      type: 'rect',
      a: { x: 0.5, y: 0.5 },
      b: { x: 0.6, y: 0.6 },
    });
    expect(crosshairPreview(crosshairStart(), 'rect')).toBeNull();
  });
});
