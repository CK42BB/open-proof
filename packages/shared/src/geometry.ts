// SPDX-License-Identifier: AGPL-3.0-only
// Viewer and annotation geometry (ADR 0009). Stored geometry is normalized: x and y in [0, 1]
// of the page width and height, plus a 0-based page index. Screen and rendition pixels are
// never stored. Page units are oriented image pixels or PDF points.
import { z } from 'zod';

export interface Pt {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}
/** `zoom` is CSS px per page unit; pan is the screen position of the page origin. */
export interface Viewport {
  zoom: number;
  panX: number;
  panY: number;
}

export const MIN_ZOOM = 0.01;
export const MAX_ZOOM = 32;

export const pageToScreen = (v: Viewport, p: Pt): Pt => ({
  x: v.panX + p.x * v.zoom,
  y: v.panY + p.y * v.zoom,
});
export const screenToPage = (v: Viewport, s: Pt): Pt => ({
  x: (s.x - v.panX) / v.zoom,
  y: (s.y - v.panY) / v.zoom,
});
export const normToPage = (n: Pt, page: Size): Pt => ({ x: n.x * page.w, y: n.y * page.h });
export const pageToNorm = (p: Pt, page: Size): Pt => ({ x: p.x / page.w, y: p.y / page.h });

export const clampZoom = (z: number, min = MIN_ZOOM, max = MAX_ZOOM) =>
  Math.min(max, Math.max(min, z));

/** Zoom by `factor`, keeping the page point under the screen point `s` fixed. */
export function zoomAt(v: Viewport, factor: number, s: Pt, min = MIN_ZOOM, max = MAX_ZOOM) {
  const zoom = clampZoom(v.zoom * factor, min, max);
  const p = screenToPage(v, s);
  return { zoom, panX: s.x - p.x * zoom, panY: s.y - p.y * zoom };
}

/** Set an absolute zoom around a screen point (used by "100%" and the zoom field). */
export const zoomTo = (v: Viewport, zoom: number, s: Pt) => zoomAt(v, zoom / v.zoom, s);

/** Fit the page inside the view with a margin, centered. */
export function fit(page: Size, view: Size, margin = 24): Viewport {
  const zoom = clampZoom(Math.min((view.w - 2 * margin) / page.w, (view.h - 2 * margin) / page.h));
  return { zoom, panX: (view.w - page.w * zoom) / 2, panY: (view.h - page.h * zoom) / 2 };
}

/** Keep at least `keep` (fraction) of the page's width and height inside the view. */
export function clampPan(v: Viewport, page: Size, view: Size, keep = 0.25): Viewport {
  const pw = page.w * v.zoom;
  const ph = page.h * v.zoom;
  const kx = Math.min(pw, view.w) * keep;
  const ky = Math.min(ph, view.h) * keep;
  return {
    zoom: v.zoom,
    panX: Math.min(view.w - kx, Math.max(kx - pw, v.panX)),
    panY: Math.min(view.h - ky, Math.max(ky - ph, v.panY)),
  };
}

// ----- Deep Zoom (DZI) -----

/** Highest DZI level: the full-resolution image. Level 0 is 1×1 px. */
export const dziMaxLevel = (w: number, h: number) => Math.ceil(Math.log2(Math.max(w, h, 1)));

/** Pixel size of a level. */
export function dziLevelSize(level: number, w: number, h: number): Size {
  const scale = 2 ** (dziMaxLevel(w, h) - level);
  return { w: Math.ceil(w / scale), h: Math.ceil(h / scale) };
}

/** Lowest level whose resolution still covers the display (device px per source px). */
export function dziLevelFor(zoom: number, dpr: number, w: number, h: number) {
  const L = dziMaxLevel(w, h);
  const scale = Math.min(1, zoom * dpr);
  return Math.max(0, L - Math.max(0, Math.floor(Math.log2(1 / scale))));
}

/** Visible tile index range at a level, for a viewport over a page of `page` units. */
export function dziVisibleTiles(
  v: Viewport,
  view: Size,
  page: Size,
  level: number,
  tileSize = 256,
  ring = 0,
) {
  const lvl = dziLevelSize(level, page.w, page.h);
  const k = lvl.w / page.w; // level px per page unit
  const a = screenToPage(v, { x: 0, y: 0 });
  const b = screenToPage(v, { x: view.w, y: view.h });
  const cols = Math.ceil(lvl.w / tileSize);
  const rows = Math.ceil(lvl.h / tileSize);
  const clamp = (n: number, max: number) => Math.max(0, Math.min(max - 1, n));
  return {
    x0: clamp(Math.floor((a.x * k) / tileSize) - ring, cols),
    y0: clamp(Math.floor((a.y * k) / tileSize) - ring, rows),
    x1: clamp(Math.floor((b.x * k) / tileSize) + ring, cols),
    y1: clamp(Math.floor((b.y * k) / tileSize) + ring, rows),
    cols,
    rows,
  };
}

// ----- Annotation model -----

const coord = z.number().min(-0.05).max(1.05);
export const NormPt = z.object({ x: coord, y: coord });
export type NormPt = z.infer<typeof NormPt>;

export const MAX_FREEHAND_POINTS = 2000;

export const Shape = z.discriminatedUnion('type', [
  z.object({ type: z.literal('pin') }),
  z.object({ type: z.literal('rect'), a: NormPt, b: NormPt }),
  z.object({ type: z.literal('ellipse'), a: NormPt, b: NormPt }),
  z.object({ type: z.literal('arrow'), from: NormPt, to: NormPt }),
  z.object({
    type: z.literal('freehand'),
    points: z.array(NormPt).min(2).max(MAX_FREEHAND_POINTS),
    widthRel: z.number().min(0.0005).max(0.02),
  }),
  z.object({
    type: z.literal('highlight'),
    rects: z
      .array(z.object({ a: NormPt, b: NormPt }))
      .min(1)
      .max(200),
    quote: z.string().max(2000),
  }),
]);
export type Shape = z.infer<typeof Shape>;
export type ShapeType = Shape['type'];
export const SHAPE_TYPES: readonly ShapeType[] = [
  'pin',
  'rect',
  'ellipse',
  'arrow',
  'freehand',
  'highlight',
];

/** Where the numbered pin sits for a shape. */
export function pinFor(shape: Shape, fallback: NormPt): NormPt {
  switch (shape.type) {
    case 'pin':
      return fallback;
    case 'rect':
    case 'ellipse':
      return { x: Math.min(shape.a.x, shape.b.x), y: Math.min(shape.a.y, shape.b.y) };
    case 'arrow':
      return shape.from;
    case 'freehand':
      return shape.points[0]!;
    case 'highlight': {
      const r = shape.rects[0]!;
      return { x: Math.min(r.a.x, r.b.x), y: Math.min(r.a.y, r.b.y) };
    }
  }
}

/** Ramer–Douglas–Peucker polyline simplification (ε in normalized units). */
export function simplify(points: Pt[], epsilon = 0.0015): Pt[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const a = points[s]!;
    const b = points[e]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    let max = -1;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const p = points[i]!;
      const d =
        len === 0
          ? Math.hypot(p.x - a.x, p.y - a.y)
          : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > epsilon && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Simplify until the point budget is met (raising ε as needed). */
export function simplifyToBudget(points: Pt[], max = MAX_FREEHAND_POINTS, epsilon = 0.0015) {
  let eps = epsilon;
  let out = simplify(points, eps);
  while (out.length > max) {
    eps *= 2;
    out = simplify(points, eps);
  }
  return out;
}

/** On-screen stroke width for a relative width, clamped so marks read at any zoom. */
export const strokePx = (widthRel: number, pageW: number, zoom: number) =>
  Math.min(8, Math.max(1.5, widthRel * pageW * zoom));

/** Default stroke for shapes other than freehand, relative to page width. */
export const DEFAULT_WIDTH_REL = 0.003;

/** Sort key for "by position": page, then y, then x. */
export const positionOrder = (a: { page: number; at: Pt }, b: { page: number; at: Pt }) =>
  a.page - b.page || a.at.y - b.at.y || a.at.x - b.at.x;

/** Bounding box of a shape in normalized units (for crops and hit-testing). */
export function shapeBounds(shape: Shape, at: NormPt) {
  const pts: Pt[] =
    shape.type === 'pin'
      ? [at]
      : shape.type === 'rect' || shape.type === 'ellipse'
        ? [shape.a, shape.b]
        : shape.type === 'arrow'
          ? [shape.from, shape.to]
          : shape.type === 'freehand'
            ? shape.points
            : shape.rects.flatMap((r) => [r.a, r.b]);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
  };
}

// ----- Carry-forward (PRD A-7) -----

/**
 * Whether a carried thread's position may no longer match the artwork: the page is missing
 * from the new version, or its aspect ratio changed by more than 1%.
 */
export function positionMayHaveChanged(
  page: number,
  from: Size[],
  to: Size[],
  tolerance = 0.01,
): boolean {
  const a = from[page];
  const b = to[page];
  if (!a || !b) return true;
  const ra = a.w / a.h;
  const rb = b.w / b.h;
  return Math.abs(ra - rb) / ra > tolerance;
}
