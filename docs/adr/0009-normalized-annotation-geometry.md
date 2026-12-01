# 9. Normalized annotation geometry

- **Status:** Proposed (from PRD §13; accept before M1)
- **Date:** 2026-12-01

## Context

Comments are pinned to positions on artwork that is shown at many sizes: preview images, Deep Zoom tiles, vector PDF pages, video frames, and side-by-side or overlaid in compare.

## Decision

- Anchors and shapes are stored in **page- or frame-normalized coordinates** (x and y in [0, 1]) plus a page index, and for video **integer frames with rational fps** (`fps_num/fps_den`).
- Pixel coordinates of any specific rendition are never stored.

## Consequences

- Any resolution, compare overlays and carry-forward work without reprojection.
- Rotated or cropped new versions misalign carried comments. They are flagged "position may have changed" when the page aspect ratio differs by more than 1%.
