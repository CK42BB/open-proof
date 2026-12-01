---
name: proof-viewer-annotation
description: Build OpenProof's review viewer - Stage/Viewport math, Deep Zoom tile renderer, pdf.js page renderer, the normalized annotation model and SVG layer, annotation tools, comment panel and threads, carry-forward across versions, compare modes (side-by-side, overlay, swipe, difference, PDF text diff), keyboard and screen-reader operation, and performance budgets. Use for any work in products/proof/web/src/{viewer,review} or products/proof/shared/src/geometry.ts.
---

# Viewer and annotation

Read PRD §6.5–6.7, §8.7 and ADR 0009 first. This is the screen users judge the product by, so the bar is senior-designer quality.

## 1. Mental model

```
<Stage>                      owns Viewport {zoom, panX, panY, rotation, page|frame}
  <Renderer/>                TileRenderer | PdfRenderer | VideoRenderer | WaveformRenderer | ModelRenderer(P2)
  <AnnotationLayer/>         one <svg viewBox="0 0 W H"> in PAGE UNITS, CSS-transformed by the viewport
  <Pins/>                    numbered markers (HTML, so they stay crisp and focusable)
</Stage>
```

- **Page units:** image px (oriented) or PDF points. `W×H` comes from version metadata (`page_sizes_json` / width, height).
- **Stored geometry is normalized:** x ∈ [0,1] of W, y ∈ [0,1] of H. Convert at the edges only (`normToPage`, `pageToNorm`). Never store screen or rendition pixels.
- Viewport transform: `screen = pan + page × zoom`, where `zoom` is CSS px per page unit. Rotation is a view transform applied around the page center. Annotation coordinates are unaffected.

## 2. Viewport math (tested reference implementation; put it in `shared/src/geometry.ts`)

```ts
export interface Viewport {
  zoom: number;
  panX: number;
  panY: number;
}
export const pageToScreen = (v: Viewport, p: Pt) => ({
  x: v.panX + p.x * v.zoom,
  y: v.panY + p.y * v.zoom,
});
export const screenToPage = (v: Viewport, s: Pt) => ({
  x: (s.x - v.panX) / v.zoom,
  y: (s.y - v.panY) / v.zoom,
});
/** Zoom keeping the page point under the cursor fixed. */
export function zoomAt(v: Viewport, factor: number, s: Pt, min = 0.01, max = 32): Viewport {
  const z = Math.min(max, Math.max(min, v.zoom * factor));
  const p = screenToPage(v, s);
  return { zoom: z, panX: s.x - p.x * z, panY: s.y - p.y * z };
}
export function fit(page: Size, view: Size, margin = 24): Viewport {
  const z = Math.min((view.w - 2 * margin) / page.w, (view.h - 2 * margin) / page.h);
  return { zoom: z, panX: (view.w - page.w * z) / 2, panY: (view.h - page.h * z) / 2 };
}
export const normToPage = (n: Pt, page: Size) => ({ x: n.x * page.w, y: n.y * page.h });
export const pageToNorm = (p: Pt, page: Size) => ({ x: p.x / page.w, y: p.y / page.h });
```

**Input handling:**

| Input                            | Action                                                                            |
| -------------------------------- | --------------------------------------------------------------------------------- |
| Wheel + Ctrl/⌘ or trackpad pinch | `zoomAt(v, exp(-deltaY × 0.0015), cursor)`                                        |
| Plain wheel                      | Pan                                                                               |
| Space-drag or middle-drag        | Pan                                                                               |
| Touch                            | Two-finger pinch zoom around the midpoint; one-finger pan when the tool is _Hand_ |
| `0`                              | Fit                                                                               |
| `1`                              | 100%                                                                              |
| `+` / `-`                        | ×1.25 around the view center                                                      |
| Arrow keys                       | Pan by 10% of the view                                                            |

Clamp pan so at least 25% of the page stays visible.

## 3. TileRenderer (Deep Zoom)

```ts
export const dziMaxLevel = (w: number, h: number) => Math.ceil(Math.log2(Math.max(w, h)));
/** Lowest level whose resolution still covers the display (device px per source px). */
export function dziLevelFor(zoom: number, dpr: number, w: number, h: number) {
  const L = dziMaxLevel(w, h);
  const scale = Math.min(1, zoom * dpr);
  return Math.max(0, L - Math.max(0, Math.floor(Math.log2(1 / scale))));
}
// Level l has size ceil(w / 2^(L-l)) × ceil(h / 2^(L-l)); tiles of 256 px with overlap 1.
```

- Compute the visible tile range from `screenToPage` of the view corners, divided by `2^(L−l) × 256`.
- Draw the **coarser level first**, then sharper tiles as they arrive (no blank flashes). Decode with `createImageBitmap` off the main thread.
- Cache tiles in an LRU of ~300 bitmaps. Prefetch one ring beyond the view.
- Under 4,096 px there are no tiles: draw the single preview with the same transform.
- One `<canvas>` sized to view × DPR. Redraw in `requestAnimationFrame` only when the viewport or tiles change.

## 4. PdfRenderer (pdf.js, same major version as the server)

- Load with `getDocument({ url, isEvalSupported: false })` from the authorized rendition/source URL. Render the current page with `page.render({ canvasContext, viewport: page.getViewport({ scale: zoom * dpr, rotation }) })`.
- While zooming, scale the last bitmap with CSS for instant feedback. Re-render at the new scale 150 ms after the gesture ends. Cancel stale render tasks (`renderTask.cancel()`).
- Above ~400% zoom, render only the visible clip (`transform` + canvas the size of the view) so memory stays flat.
- **Text layer:** use pdf.js `TextLayer` for selection. The _Highlight_ tool converts the selection's client rects into normalized rects on that page (`shape.type='highlight'`, `rects[]`) and stores the selected text in `meta.quote` for search and accessibility.
- Page strip: virtualized thumbnails from the server `page_thumb` renditions, with a comment-count badge per page.

## 5. Annotation model (`shared/src/geometry.ts`)

```ts
type Norm = { x: number; y: number }; // 0..1
type Shape =
  | { type: 'pin' } // anchor only
  | { type: 'rect' | 'ellipse'; a: Norm; b: Norm }
  | { type: 'arrow'; from: Norm; to: Norm }
  | { type: 'freehand'; points: Norm[]; widthRel: number } // simplified (RDP ε = 0.0015)
  | { type: 'highlight'; rects: Array<{ a: Norm; b: Norm }>; quote: string };
interface Anchor {
  page: number; // 0-based; 0 for single images
  at: Norm; // where the numbered pin sits
  frameStart?: number;
  frameEnd?: number; // video (integer frames)
  msStart?: number;
  msEnd?: number; // audio
}
```

- **Validation (Zod):** coordinates within [−0.05, 1.05] (shapes may slightly overhang); max 2,000 freehand points after simplification; `widthRel` in [0.0005, 0.02].
- **Pin placement:**
  - rect/ellipse: top-left corner;
  - arrow: tail;
  - freehand: first point;
  - highlight: first rect's top-left.
- **Stroke width** on screen = `widthRel × W × zoom`, clamped to [1.5, 8] CSS px so marks read at any zoom.
- **Outline:** each shape renders twice, a 1 px dark `rgba(0,0,0,.55)` underlay then the colored stroke, or use `paint-order: stroke` with an outline color. This keeps marks legible on any artwork.

## 6. Tools and interaction

**Toolbar** (left of the viewer; keys in brackets): Hand [H], Comment/pin [C], Rectangle [R], Ellipse [E], Arrow [A], Draw [D], Highlight text [T, PDF only], Measure [M, P1]. Color picker shows the 8 annotation tokens.

**Flow:**

1. Select a tool.
2. Press and drag (or click for a pin). The shape previews live.
3. On release the composer opens anchored beside the pin, with focus in the textarea.
4. Post → optimistic thread with a temp number → server confirms the number → `thread.created` updates the others.
5. Esc cancels and removes the draft shape.

- **Internal/Everyone toggle** sits in the composer, defaulting to **Everyone** for guests (they can't choose) and to the project default for internal users. Internal drafts show a distinct dashed outline and an "Internal" chip. Never rely on color alone.
- Selecting a thread highlights its shape, scrolls the panel and pans the stage to the pin if it's off-screen (animated, unless reduced motion).
- Threads panel: tabs for **Open** and **Resolved**; filter by page, author, internal/everyone and mine; sort by position (page → y → x), time or newest. Keys: J/K next/previous, R resolve/reopen, Enter reply, E edit own.

## 7. Keyboard and screen-reader annotation (required, P0)

- **Crosshair mode:** with the Comment tool active, press `Enter` on the stage to show a crosshair at the view center. Arrow keys move it by 1% (Shift: 10%). Enter places the pin. For a rect, place the first corner, move, press Enter for the second corner.
- Pins are real `<button>` elements with the accessible name "Comment 4 by Ana, page 2, open: Make the logo bigger…".
- An **annotation list** (panel) mirrors the canvas fully. Everything doable on the canvas is doable from the list, except drawing freehand shapes.
- `aria-live="polite"` region announces "New comment 7 from Ben on page 3".

## 8. Carry-forward (A-7)

When version n+1 becomes ready:

1. List open threads of version n.
2. Compare page counts and aspect ratios. A page whose aspect differs by more than 1%, or a missing page, gets flagged `position_may_have_changed`.
3. The uploader sees a sheet listing each thread with a thumbnail crop: **Carry** (default for open), **Resolve**, **Leave on v{n}**.
4. Carried threads get a new row on version n+1 with `carried_from_id`, the same normalized geometry, a new number and a ghosted style until someone interacts. Comments stay on the original thread and are shown through the link (single conversation, no duplicate rows).

## 9. Compare (X-1…X-4)

- **Side-by-side:** two Stages sharing **one** Viewport object (sync on by default; a lock toggle disables it). Pages align by index. Each side has its own version picker.
- **Overlay:** draw A, then B with `globalAlpha = opacity`. Slider 0–100. Keys `[` and `]` step by 10.
- **Swipe:** clip B by an `x` divider in screen space. The divider is draggable and keyboard-movable (← →).
- **Difference** (P1): rasterize both at the current view scale into offscreen canvases (≤ 2,048 px), run `pixelmatch(a, b, out, w, h, { threshold: 0.1, includeAA: false })` in a Worker, and show `out` as a heatmap layer with the changed-pixel percentage. When page sizes differ, show a notice instead of a misleading diff.
- **PDF text diff** (P1): diff the server text layers word by word (`diffWordsWithSpace` from `diff`). Highlight insertions on B and deletions on A, and list changes in the panel with jump links.
- Video compare: two `<video>` elements, A as the master clock; B follows via `requestVideoFrameCallback` and re-seeks if drift exceeds half a frame.

## 10. Performance budgets (verify with Playwright traces in CI)

- Pan/zoom at 60 fps on a 40 MP tiled image and a 100-page vector PDF (page render ≤ 120 ms at fit on a 2020 laptop).
- 500 threads on one page: annotation layer renders under 16 ms (memoized shapes, `content-visibility` on the panel list, virtualized beyond 100 items).
- First meaningful paint < 1.5 s: preview or first tile level loads before the full pdf.js worker.

## 11. Tests

- **Unit:** geometry (round-trips, zoom anchoring, tile levels: the reference implementation is tested in this kit), RDP simplification bounds, carry-forward classification.
- **Component:** tools state machine (draft → placed → posted/cancelled).
- **Playwright:**
  - place each shape with the mouse and with the keyboard crosshair;
  - verify the same normalized geometry renders identically at 50%, 100% and 400% (screenshot compare within the annotation bounding box);
  - compare-sync test.
- **Accessibility:** axe scan of the viewer in both themes; keyboard-only script that creates, replies to and resolves a comment.
