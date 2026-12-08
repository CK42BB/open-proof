// SPDX-License-Identifier: AGPL-3.0-only
// Per-pixel difference for Compare (PRD X-3). Pure functions over RGBA buffers, so they run
// the same in the diff worker, on the main thread as a fallback, and in unit tests.
// Both versions are drawn at the same size (preview resolution or less) before they get here.

export type Rgb = readonly [number, number, number];

/** A changed area, normalized to the page (0–1). */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Changed pixels inside the area. */
  pixels: number;
}

export interface DiffResult {
  /** RGBA heatmap: the newer version in dimmed gray, changed pixels in the highlight color. */
  pixels: Uint8ClampedArray;
  w: number;
  h: number;
  changed: number;
  total: number;
  regions: Region[];
  /** More areas were found than listed (the largest are kept). */
  moreRegions: number;
}

/** Longest edge the difference is computed at. Previews are at most 4,096 px. */
export const MAX_DIFF_EDGE = 2048;
export const MAX_REGIONS = 50;

/** Working size: the newer page's preview, scaled down to `MAX_DIFF_EDGE` if needed. */
export function diffSize(w: number, h: number, max = MAX_DIFF_EDGE) {
  const s = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/**
 * 3 × 3 box blur of the RGB channels (alpha is ignored). Lossy previews scatter small errors
 * along sharp edges; averaging each pixel with its neighbours cancels that noise out, while a
 * real change, even a thin line of text, still shows.
 */
export function blur3(px: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const row = new Uint16Array(n * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      for (let c = 0; c < 3; c++) {
        let s = px[i * 4 + c]!;
        if (x > 0) s += px[(i - 1) * 4 + c]!;
        if (x < w - 1) s += px[(i + 1) * 4 + c]!;
        row[i * 3 + c] = s;
      }
    }
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    const cy = 1 + (y > 0 ? 1 : 0) + (y < h - 1 ? 1 : 0);
    for (let x = 0; x < w; x++) {
      const cx = 1 + (x > 0 ? 1 : 0) + (x < w - 1 ? 1 : 0);
      const i = y * w + x;
      for (let c = 0; c < 3; c++) {
        let s = row[i * 3 + c]!;
        if (y > 0) s += row[(i - w) * 3 + c]!;
        if (y < h - 1) s += row[(i + w) * 3 + c]!;
        out[i * 4 + c] = Math.round(s / (cx * cy));
      }
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

/**
 * Per-pixel delta (largest channel difference, 0–255, after a 3 × 3 blur) between two
 * same-sized RGBA buffers, and the luminance of `base` (the newer version) for the backdrop.
 */
export function prepare(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  base: Uint8ClampedArray,
  w: number,
  h: number,
): { delta: Uint8Array; gray: Uint8Array } {
  const n = w * h;
  const sa = blur3(a, w, h);
  const sb = blur3(b, w, h);
  const delta = new Uint8Array(n);
  const gray = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const dr = Math.abs(sa[p]! - sb[p]!);
    const dg = Math.abs(sa[p + 1]! - sb[p + 1]!);
    const db = Math.abs(sa[p + 2]! - sb[p + 2]!);
    delta[i] = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db;
    gray[i] = (base[p]! * 77 + base[p + 1]! * 150 + base[p + 2]! * 29) >> 8;
  }
  return { delta, gray };
}

/** Sensitivity (0–100, higher shows smaller changes) → delta threshold (0–255). */
export const thresholdFor = (sensitivity: number) =>
  Math.round(((100 - Math.min(100, Math.max(0, sensitivity))) / 100) * 255);

/** Draw the heatmap. A pixel counts as changed when its delta is above `threshold`. */
export function heatmap(
  delta: Uint8Array,
  gray: Uint8Array,
  threshold: number,
  color: Rgb,
): { pixels: Uint8ClampedArray; changed: number } {
  const n = delta.length;
  const pixels = new Uint8ClampedArray(n * 4);
  let changed = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (delta[i]! > threshold) {
      changed++;
      pixels[p] = color[0];
      pixels[p + 1] = color[1];
      pixels[p + 2] = color[2];
    } else {
      // Dimmed: a dark, low-contrast gray, so the highlight stands out by lightness as well
      // as hue (the numbered outlines are the cue that doesn't rely on color at all).
      const v = 32 + ((gray[i]! * 90) >> 8);
      pixels[p] = v;
      pixels[p + 1] = v;
      pixels[p + 2] = v;
    }
    pixels[p + 3] = 255;
  }
  return { pixels, changed };
}

/** Cell size of the coarse grid that groups changed pixels into areas. */
export const cellFor = (w: number, h: number) => Math.max(4, Math.ceil(Math.max(w, h) / 64));

/**
 * Group the set cells of a grid into clusters (8-connected) and return each cluster's cell
 * indices. Pure; the unit tests drive it with hand-drawn grids.
 */
export function clusterCells(grid: ArrayLike<number>, cols: number, rows: number): number[][] {
  const seen = new Uint8Array(cols * rows);
  const out: number[][] = [];
  const stack: number[] = [];
  for (let start = 0; start < cols * rows; start++) {
    if (!grid[start] || seen[start]) continue;
    const cluster: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const c = stack.pop()!;
      cluster.push(c);
      const cx = c % cols;
      const cy = (c - cx) / cols;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
          const k = y * cols + x;
          if (grid[k] && !seen[k]) {
            seen[k] = 1;
            stack.push(k);
          }
        }
    }
    out.push(cluster.sort((p, q) => p - q));
  }
  return out;
}

/**
 * Changed areas: changed pixels are counted per grid cell, neighbouring cells are clustered,
 * and each cluster's tight pixel bounds become a region. Regions come in reading order (top to
 * bottom, then left to right); past `maxRegions`, the largest are kept. Specks of fewer than
 * `minPixels` changed pixels (stray compression noise) aren't listed; the heatmap still shows them.
 */
export function findRegions(
  delta: Uint8Array,
  w: number,
  h: number,
  threshold: number,
  opts: { cell?: number; minPixels?: number; maxRegions?: number } = {},
): { regions: Region[]; more: number } {
  const cell = opts.cell ?? cellFor(w, h);
  const minPixels = opts.minPixels ?? 4;
  const maxRegions = opts.maxRegions ?? MAX_REGIONS;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  const count = new Uint32Array(cols * rows);
  const x0 = new Int32Array(cols * rows).fill(w);
  const y0 = new Int32Array(cols * rows).fill(h);
  const x1 = new Int32Array(cols * rows).fill(-1);
  const y1 = new Int32Array(cols * rows).fill(-1);
  for (let y = 0; y < h; y++) {
    const row = ((y / cell) | 0) * cols;
    for (let x = 0; x < w; x++) {
      if (delta[y * w + x]! <= threshold) continue;
      const c = row + ((x / cell) | 0);
      count[c] = count[c]! + 1;
      if (x < x0[c]!) x0[c] = x;
      if (x > x1[c]!) x1[c] = x;
      if (y < y0[c]!) y0[c] = y;
      if (y > y1[c]!) y1[c] = y;
    }
  }
  const grid = new Uint8Array(cols * rows);
  for (let c = 0; c < grid.length; c++) grid[c] = count[c]! > 0 ? 1 : 0;
  let regions = clusterCells(grid, cols, rows).map((cells) => {
    let bx0 = w;
    let by0 = h;
    let bx1 = -1;
    let by1 = -1;
    let pixels = 0;
    for (const c of cells) {
      bx0 = Math.min(bx0, x0[c]!);
      by0 = Math.min(by0, y0[c]!);
      bx1 = Math.max(bx1, x1[c]!);
      by1 = Math.max(by1, y1[c]!);
      pixels += count[c]!;
    }
    return { x: bx0 / w, y: by0 / h, w: (bx1 - bx0 + 1) / w, h: (by1 - by0 + 1) / h, pixels };
  });
  regions = regions.filter((r) => r.pixels >= minPixels);
  const more = Math.max(0, regions.length - maxRegions);
  if (more) regions = [...regions].sort((p, q) => q.pixels - p.pixels).slice(0, maxRegions);
  regions.sort((p, q) => p.y - q.y || p.x - q.x);
  return { regions, more };
}

/** Everything the worker does for one sensitivity setting. */
export function runDiff(
  delta: Uint8Array,
  gray: Uint8Array,
  w: number,
  h: number,
  threshold: number,
  color: Rgb,
): DiffResult {
  const { pixels, changed } = heatmap(delta, gray, threshold, color);
  const { regions, more } = findRegions(delta, w, h, threshold);
  return { pixels, w, h, changed, total: w * h, regions, moreRegions: more };
}

export type Position =
  | 'top-left'
  | 'top'
  | 'top-right'
  | 'left'
  | 'middle'
  | 'right'
  | 'bottom-left'
  | 'bottom'
  | 'bottom-right';

/** Where a region's centre sits, in thirds of the page. */
export function positionOf(r: Pick<Region, 'x' | 'y' | 'w' | 'h'>): Position {
  const col = Math.min(2, Math.floor((r.x + r.w / 2) * 3));
  const row = Math.min(2, Math.floor((r.y + r.h / 2) * 3));
  const grid: Position[][] = [
    ['top-left', 'top', 'top-right'],
    ['left', 'middle', 'right'],
    ['bottom-left', 'bottom', 'bottom-right'],
  ];
  return grid[row]![col]!;
}

/** Share of changed pixels, for the summary: none, under 1%, or a rounded percentage. */
export function changedShare(changed: number, total: number) {
  if (changed <= 0 || total <= 0) return { kind: 'none' as const, percent: 0 };
  const pct = (changed / total) * 100;
  if (pct < 1) return { kind: 'tiny' as const, percent: pct };
  return { kind: 'some' as const, percent: Math.round(pct) };
}
