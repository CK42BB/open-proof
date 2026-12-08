// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { screenToPage } from '@opensuite/proof-shared';
import {
  defaultPair,
  focusRect,
  isMode,
  mapViewport,
  modesFor,
  pagesFor,
  swipeKey,
} from './compare';

const view = { w: 800, h: 600 };

describe('mapViewport', () => {
  it('is the identity for the same page and view', () => {
    const vp = { zoom: 0.5, panX: 100, panY: 40 };
    const m = mapViewport(vp, { w: 1000, h: 800 }, { w: 1000, h: 800 }, view);
    expect(m.zoom).toBeCloseTo(0.5);
    expect(m.panX).toBeCloseTo(100);
    expect(m.panY).toBeCloseTo(40);
  });

  it('draws a 2× re-export at the same width, centred on the same point', () => {
    const from = { w: 1000, h: 500 };
    const to = { w: 2000, h: 1000 };
    const vp = { zoom: 0.6, panX: -50, panY: 20 };
    const m = mapViewport(vp, from, to, view);
    expect(m.zoom).toBeCloseTo(0.3);
    expect(to.w * m.zoom).toBeCloseTo(from.w * vp.zoom);
    const ca = screenToPage(vp, { x: 400, y: 300 });
    const cb = screenToPage(m, { x: 400, y: 300 });
    expect(cb.x / to.w).toBeCloseTo(ca.x / from.w);
    expect(cb.y / to.h).toBeCloseTo(ca.y / from.h);
  });

  it('maps between panes of different sizes and back', () => {
    const a = { w: 600, h: 900 };
    const b = { w: 612, h: 792 };
    const vp = { zoom: 1.2, panX: 10, panY: -300 };
    const other = { w: 400, h: 300 };
    const there = mapViewport(vp, a, b, view, other);
    const back = mapViewport(there, b, a, other, view);
    expect(back.zoom).toBeCloseTo(vp.zoom);
    expect(back.panX).toBeCloseTo(vp.panX);
    expect(back.panY).toBeCloseTo(vp.panY);
  });
});

describe('pagesFor', () => {
  it('moves both sides together and clamps the shorter one', () => {
    expect(pagesFor(0, 3, 3)).toEqual({ page: 0, pageCount: 3, a: 0, b: 0, clamped: null });
    expect(pagesFor(4, 5, 3)).toEqual({ page: 4, pageCount: 5, a: 4, b: 2, clamped: 'b' });
    expect(pagesFor(3, 2, 4)).toMatchObject({ a: 1, b: 3, clamped: 'a' });
    expect(pagesFor(9, 2, 2)).toMatchObject({ page: 1, clamped: null });
    expect(pagesFor(-1, 0, 0)).toEqual({ page: 0, pageCount: 1, a: 0, b: 0, clamped: null });
  });
});

describe('defaultPair', () => {
  const vs = [
    { id: 'v3', number: 3 },
    { id: 'v1', number: 1 },
    { id: 'v2', number: 2 },
  ];
  it('current against the one before it', () => {
    expect(defaultPair(vs, 'v3')).toEqual({ a: 'v2', b: 'v3' });
    expect(defaultPair(vs, 'v2')).toEqual({ a: 'v1', b: 'v2' });
  });
  it('falls back sensibly', () => {
    expect(defaultPair(vs, 'v1')).toEqual({ a: 'v3', b: 'v1' });
    expect(defaultPair(vs, null)).toEqual({ a: 'v2', b: 'v3' });
    expect(defaultPair([{ id: 'x', number: 1 }], 'x')).toEqual({ a: null, b: 'x' });
    expect(defaultPair([], null)).toEqual({ a: null, b: null });
  });
});

describe('swipe and modes', () => {
  it('steps the divider with the keyboard', () => {
    expect(swipeKey(0.5, 'ArrowRight')).toBeCloseTo(0.52);
    expect(swipeKey(0.5, 'ArrowLeft', true)).toBeCloseTo(0.4);
    expect(swipeKey(0.99, 'ArrowUp')).toBe(1);
    expect(swipeKey(0.01, 'ArrowDown')).toBe(0);
    expect(swipeKey(0.5, 'PageUp')).toBeCloseTo(0.6);
    expect(swipeKey(0.5, 'PageDown')).toBeCloseTo(0.4);
    expect(swipeKey(0.5, 'Home')).toBe(0);
    expect(swipeKey(0.5, 'End')).toBe(1);
    expect(swipeKey(0.5, 'x')).toBeNull();
  });
  it('recognizes modes', () => {
    expect(isMode('swipe')).toBe(true);
    expect(isMode('difference')).toBe(true);
    expect(isMode('text')).toBe(true);
    expect(isMode('diff')).toBe(false);
    expect(isMode(null)).toBe(false);
  });
  it('offers text changes only when both versions are PDFs', () => {
    expect(modesFor('pdf', 'pdf')).toContain('text');
    expect(modesFor('image', 'image')).not.toContain('text');
    expect(modesFor('pdf', 'image')).not.toContain('text');
    expect(modesFor('image', 'image')).toContain('difference');
  });
});

describe('focusRect', () => {
  it('centres the rectangle with room around it', () => {
    const vp = focusRect({ x: 100, y: 200, w: 50, h: 20 }, view, 100);
    // 50 wide plus 25% each side = 75 → 800 / 75; 20 tall → 30 → 600 / 30. The smaller wins.
    expect(vp.zoom).toBeCloseTo(800 / 75);
    const c = screenToPage(vp, { x: 400, y: 300 });
    expect(c.x).toBeCloseTo(125);
    expect(c.y).toBeCloseTo(210);
  });
  it('never zooms past the cap', () => {
    expect(focusRect({ x: 0, y: 0, w: 1, h: 1 }, view, 4).zoom).toBe(4);
  });
});
