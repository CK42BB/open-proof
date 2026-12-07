// SPDX-License-Identifier: AGPL-3.0-only
// Pure math for Compare (PRD X-1, X-2). Two versions can have different page sizes (a
// re-exported banner at 2×, a PDF page that changed format), so one side's viewport is mapped
// onto the other by keeping the same normalized centre and the same displayed page width.
import { screenToPage, type Size, type Viewport } from '@opensuite/proof-shared';

export type CompareMode = 'side' | 'overlay' | 'swipe' | 'difference' | 'text';
export const COMPARE_MODES: readonly CompareMode[] = [
  'side',
  'overlay',
  'swipe',
  'difference',
  'text',
];

export const isMode = (v: string | null): v is CompareMode =>
  (COMPARE_MODES as readonly (string | null)[]).includes(v);

/** The modes two versions can use: text changes need both to be PDFs (PRD X-4). */
export function modesFor(viewerA: string | undefined, viewerB: string | undefined) {
  return COMPARE_MODES.filter((m) => m !== 'text' || (viewerA === 'pdf' && viewerB === 'pdf'));
}

/**
 * A viewport that shows `rect` (page units) centred in `view` with some room around it, never
 * zoomed in past `maxZoom` (a one-word change shouldn't fill the screen with one letter).
 */
export function focusRect(
  rect: { x: number; y: number; w: number; h: number },
  view: Size,
  maxZoom: number,
  pad = 0.25,
): Viewport {
  const w = Math.max(rect.w, 1) * (1 + 2 * pad);
  const h = Math.max(rect.h, 1) * (1 + 2 * pad);
  const zoom = Math.min(view.w / w, view.h / h, maxZoom);
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  return { zoom, panX: view.w / 2 - cx * zoom, panY: view.h / 2 - cy * zoom };
}

/**
 * Map a viewport on page `from` (shown in `fromView`) to page `to` (shown in `toView`), so
 * the same normalized point sits at each view's centre and both pages are drawn equally wide.
 */
export function mapViewport(
  vp: Viewport,
  from: Size,
  to: Size,
  fromView: Size,
  toView: Size = fromView,
): Viewport {
  const c = screenToPage(vp, { x: fromView.w / 2, y: fromView.h / 2 });
  const nx = c.x / from.w;
  const ny = c.y / from.h;
  const zoom = (vp.zoom * from.w) / to.w;
  return {
    zoom,
    panX: toView.w / 2 - nx * to.w * zoom,
    panY: toView.h / 2 - ny * to.h * zoom,
  };
}

/** The page each side shows for a shared page index; `clamped` names the side that ran out. */
export function pagesFor(page: number, countA: number, countB: number) {
  const max = Math.max(1, countA, countB);
  const p = Math.min(Math.max(0, page), max - 1);
  const a = Math.min(p, Math.max(0, countA - 1));
  const b = Math.min(p, Math.max(0, countB - 1));
  return {
    page: p,
    pageCount: max,
    a,
    b,
    clamped: (a !== p ? 'a' : b !== p ? 'b' : null) as 'a' | 'b' | null,
  };
}

/** Default pair: B is the current version, A the one before it (versions newest first). */
export function defaultPair(
  versions: ReadonlyArray<{ id: string; number: number }>,
  currentId: string | null,
): { a: string | null; b: string | null } {
  const sorted = [...versions].sort((x, y) => y.number - x.number);
  const b = sorted.find((v) => v.id === currentId) ?? sorted[0];
  if (!b) return { a: null, b: null };
  const a = sorted.find((v) => v.number < b.number) ?? sorted.find((v) => v.id !== b.id) ?? null;
  return { a: a?.id ?? null, b: b.id };
}

/** Swipe divider position after a key press (0–1). */
export function swipeKey(pos: number, key: string, shift = false): number | null {
  const step = shift ? 0.1 : 0.02;
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return Math.max(0, pos - step);
    case 'ArrowRight':
    case 'ArrowUp':
      return Math.min(1, pos + step);
    case 'PageDown':
      return Math.max(0, pos - 0.1);
    case 'PageUp':
      return Math.min(1, pos + 0.1);
    case 'Home':
      return 0;
    case 'End':
      return 1;
    default:
      return null;
  }
}
