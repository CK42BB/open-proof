// SPDX-License-Identifier: AGPL-3.0-only
// Annotation tools as a small pure state machine: draft → placed → posted or cancelled.
// The same steps drive the mouse, touch and the keyboard crosshair (PRD A-10).
import {
  DEFAULT_WIDTH_REL,
  pinFor,
  simplifyToBudget,
  type NormPt,
  type Shape,
} from '@opensuite/proof-shared';

export type Tool = 'hand' | 'pin' | 'rect' | 'ellipse' | 'arrow' | 'draw' | 'highlight';
export const DRAW_TOOLS: readonly Tool[] = ['pin', 'rect', 'ellipse', 'arrow', 'draw'];

/** A comment being placed: where its pin sits and its shape (null for a plain pin). */
export interface Draft {
  page: number;
  at: NormPt;
  shape: Shape | null;
}

/** Shapes smaller than this (normalized) are treated as a click, i.e. a pin. */
const MIN_DRAG = 0.004;

const clamp = (n: number) => Math.min(1.05, Math.max(-0.05, n));
const cl = (p: NormPt): NormPt => ({ x: clamp(p.x), y: clamp(p.y) });

/** Start a shape at a point. */
export function begin(tool: Tool, p: NormPt): Shape | null {
  const q = cl(p);
  switch (tool) {
    case 'rect':
      return { type: 'rect', a: q, b: q };
    case 'ellipse':
      return { type: 'ellipse', a: q, b: q };
    case 'arrow':
      return { type: 'arrow', from: q, to: q };
    case 'draw':
      return { type: 'freehand', points: [q, q], widthRel: DEFAULT_WIDTH_REL };
    default:
      return null;
  }
}

/** Extend a shape while dragging. */
export function extend(shape: Shape, p: NormPt): Shape {
  const q = cl(p);
  switch (shape.type) {
    case 'rect':
    case 'ellipse':
      return { ...shape, b: q };
    case 'arrow':
      return { ...shape, to: q };
    case 'freehand': {
      const last = shape.points[shape.points.length - 1]!;
      if (Math.hypot(last.x - q.x, last.y - q.y) < 0.0005) return shape;
      // The first two points start identical; replace the placeholder.
      const pts =
        shape.points.length === 2 && shape.points[0] === shape.points[1]
          ? [shape.points[0]!]
          : shape.points;
      return { ...shape, points: [...pts, q] };
    }
    default:
      return shape;
  }
}

const span = (shape: Shape) => {
  switch (shape.type) {
    case 'rect':
    case 'ellipse':
      return Math.max(Math.abs(shape.a.x - shape.b.x), Math.abs(shape.a.y - shape.b.y));
    case 'arrow':
      return Math.hypot(shape.from.x - shape.to.x, shape.from.y - shape.to.y);
    case 'freehand': {
      const xs = shape.points.map((p) => p.x);
      const ys = shape.points.map((p) => p.y);
      return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    }
    default:
      return 1;
  }
};

/**
 * Finish a gesture. A tiny drag becomes a pin at the start point. Freehand strokes are
 * simplified to the point budget. Returns the draft to open the composer with.
 */
export function finish(page: number, start: NormPt, shape: Shape | null): Draft {
  if (!shape || span(shape) < MIN_DRAG) return { page, at: cl(start), shape: null };
  let s = shape;
  if (s.type === 'freehand') s = { ...s, points: simplifyToBudget(s.points) };
  if (s.type === 'rect' || s.type === 'ellipse')
    s = {
      ...s,
      a: { x: Math.min(s.a.x, s.b.x), y: Math.min(s.a.y, s.b.y) },
      b: { x: Math.max(s.a.x, s.b.x), y: Math.max(s.a.y, s.b.y) },
    };
  return { page, at: pinFor(s, start), shape: s };
}

// ----- Keyboard crosshair -----

export interface Crosshair {
  pos: NormPt;
  /** First corner or arrow tail, once placed. */
  first: NormPt | null;
}

export const crosshairStart = (): Crosshair => ({ pos: { x: 0.5, y: 0.5 }, first: null });

export function crosshairMove(c: Crosshair, dx: number, dy: number, big: boolean): Crosshair {
  const step = big ? 0.1 : 0.01;
  const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
  return { ...c, pos: { x: clamp01(c.pos.x + dx * step), y: clamp01(c.pos.y + dy * step) } };
}

/**
 * Enter on the crosshair. Pins (and freehand, which needs a pointer) place at once; shapes
 * take two presses: the first corner, then the second.
 */
export function crosshairEnter(
  c: Crosshair,
  tool: Tool,
  page: number,
): { crosshair: Crosshair | null; draft: Draft | null } {
  if (tool === 'pin' || tool === 'draw' || tool === 'hand' || tool === 'highlight')
    return { crosshair: null, draft: { page, at: c.pos, shape: null } };
  if (!c.first) return { crosshair: { ...c, first: c.pos }, draft: null };
  const shape = extend(begin(tool, c.first)!, c.pos);
  return { crosshair: null, draft: finish(page, c.first, shape) };
}

/** Preview of the shape the crosshair would make. */
export function crosshairPreview(c: Crosshair, tool: Tool): Shape | null {
  if (!c.first) return null;
  const s = begin(tool, c.first);
  return s ? extend(s, c.pos) : null;
}
