// SPDX-License-Identifier: AGPL-3.0-only
// Canvas renderers for the Stage (PRD §8.7). Both draw into one view-sized canvas, so memory
// stays flat at any zoom:
//  - ImageDrawer: the ≤ 4,096 px preview, then Deep Zoom tiles once the view needs more detail;
//  - PdfDrawer: the server's raster preview instantly, then a crisp pdf.js render of just the
//    visible area, 150 ms after the gesture settles (stale renders are cancelled).
import {
  dziLevelFor,
  dziMaxLevel,
  dziVisibleTiles,
  type PageAssets,
  type Size,
  type Viewport,
} from '@opensuite/proof-shared';
import type { PDFPageProxy, RenderTask } from 'pdfjs-dist';

export interface Drawer {
  draw(vp: Viewport, view: Size): void;
  dispose(): void;
}

// ----- Bitmap cache (LRU) -----

const MAX_BITMAPS = 300;
/**
 * Tiles one drawer may ask for at once. Compare shows two drawers; if together they needed more
 * than the cache holds, each loaded tile would evict one the other shows and they'd redraw each
 * other forever. A third of the cache each leaves room for both plus the previews.
 */
export const TILE_BUDGET = Math.floor(MAX_BITMAPS / 3);
const cache = new Map<string, ImageBitmap>();
const pending = new Map<string, Promise<ImageBitmap | null>>();

function cached(url: string) {
  const b = cache.get(url);
  if (b) {
    cache.delete(url);
    cache.set(url, b);
  }
  return b;
}

export function loadBitmap(url: string): Promise<ImageBitmap | null> {
  const hit = cached(url);
  if (hit) return Promise.resolve(hit);
  let p = pending.get(url);
  if (!p) {
    p = fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => createImageBitmap(b))
      .then((bmp) => {
        cache.set(url, bmp);
        while (cache.size > MAX_BITMAPS) {
          const [k, old] = cache.entries().next().value as [string, ImageBitmap];
          cache.delete(k);
          old.close();
        }
        return bmp;
      })
      .catch(() => null)
      .finally(() => pending.delete(url));
    pending.set(url, p);
  }
  return p;
}

/** Size a view-sized canvas for the device pixel ratio, clear it and return its context. */
export function prepare(canvas: HTMLCanvasElement, view: Size) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(view.w * dpr));
  const h = Math.max(1, Math.round(view.h * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, dpr };
}

// ----- Images (preview + Deep Zoom) -----

interface Dzi {
  tileSize: number;
  overlap: number;
  format: string;
  w: number;
  h: number;
  base: string;
}

export async function loadDzi(url: string): Promise<Dzi | null> {
  try {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const xml = new DOMParser().parseFromString(await r.text(), 'application/xml');
    const img = xml.getElementsByTagName('Image')[0];
    const size = xml.getElementsByTagName('Size')[0];
    if (!img || !size) return null;
    return {
      tileSize: Number(img.getAttribute('TileSize')),
      overlap: Number(img.getAttribute('Overlap')),
      format: img.getAttribute('Format') ?? 'webp',
      w: Number(size.getAttribute('Width')),
      h: Number(size.getAttribute('Height')),
      base: url.replace(/image\.dzi$/, 'image_files/'),
    };
  } catch {
    return null;
  }
}

export class ImageDrawer implements Drawer {
  private preview: ImageBitmap | null = null;
  private dzi: Dzi | null = null;
  private disposed = false;
  private frame = 0;
  private onDirty: () => void;

  constructor(
    private canvas: HTMLCanvasElement,
    private page: PageAssets,
    onDirty: () => void,
  ) {
    // Many tiles arrive at once: redraw at most once per frame.
    this.onDirty = () => {
      if (this.frame || this.disposed) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        if (!this.disposed) onDirty();
      });
    };
    if (page.preview)
      void loadBitmap(page.preview).then((b) => {
        this.preview = b;
        if (!this.disposed) onDirty();
      });
    if (page.tiles)
      void loadDzi(page.tiles).then((d) => {
        this.dzi = d;
        if (!this.disposed) onDirty();
      });
  }

  draw(vp: Viewport, view: Size) {
    const { ctx, dpr } = prepare(this.canvas, view);
    const W = this.page.w;
    const H = this.page.h;
    if (this.preview) {
      // Crisp pixels when inspecting closely; smooth otherwise.
      const devicePerPx = (vp.zoom * dpr * W) / this.preview.width;
      ctx.imageSmoothingEnabled = devicePerPx < 2;
      ctx.drawImage(this.preview, vp.panX, vp.panY, W * vp.zoom, H * vp.zoom);
    }
    const d = this.dzi;
    if (!d) return;
    const k = d.w / W; // DZI pixels per page unit (1 for images)
    const L = dziMaxLevel(d.w, d.h);
    let level = dziLevelFor(vp.zoom / k, dpr, d.w, d.h);
    let levelScale = 2 ** (L - level); // DZI pixels per level pixel
    const previewScale =
      Math.max(d.w, d.h) / Math.max(this.preview?.width ?? 1, this.preview?.height ?? 1);
    if (this.preview && levelScale >= previewScale) return; // the preview is already sharp enough
    ctx.imageSmoothingEnabled = (vp.zoom * dpr) / k < 2;
    const pageInDzi = { w: d.w, h: d.h };
    const vpDzi = { zoom: vp.zoom / k, panX: vp.panX, panY: vp.panY };
    // Stay within the tile budget: drop the prefetch ring first, then go down a level.
    const count = (r: { x0: number; x1: number; y0: number; y1: number }) =>
      (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
    let ring = 1;
    let range = dziVisibleTiles(vpDzi, view, pageInDzi, level, d.tileSize, ring);
    while (count(range) > TILE_BUDGET && (ring > 0 || level > 0)) {
      if (ring > 0) ring = 0;
      else level -= 1;
      range = dziVisibleTiles(vpDzi, view, pageInDzi, level, d.tileSize, ring);
    }
    levelScale = 2 ** (L - level);
    if (this.preview && levelScale >= previewScale) return; // the budget level is no sharper
    const inView = dziVisibleTiles(vpDzi, view, pageInDzi, level, d.tileSize, 0);
    for (let y = range.y0; y <= range.y1; y++)
      for (let x = range.x0; x <= range.x1; x++) {
        const url = `${d.base}${level}/${x}_${y}.${d.format}`;
        const bmp = cached(url);
        const visible = x >= inView.x0 && x <= inView.x1 && y >= inView.y0 && y <= inView.y1;
        if (!bmp) {
          void loadBitmap(url).then((b) => {
            if (b && visible && !this.disposed) this.onDirty();
          });
          continue;
        }
        if (!visible) continue;
        const ox = (x * d.tileSize - (x > 0 ? d.overlap : 0)) * levelScale;
        const oy = (y * d.tileSize - (y > 0 ? d.overlap : 0)) * levelScale;
        const z = vp.zoom / k;
        ctx.drawImage(
          bmp,
          vp.panX + ox * z,
          vp.panY + oy * z,
          bmp.width * levelScale * z,
          bmp.height * levelScale * z,
        );
      }
  }

  dispose() {
    this.disposed = true;
    if (this.frame) cancelAnimationFrame(this.frame);
  }
}

// ----- PDF pages (pdf.js) -----

/** PDF paper color, from the viewer canvas tokens. */
let paperColor = '';
const paper = () =>
  (paperColor ||= getComputedStyle(document.documentElement)
    .getPropertyValue('--viewer-white')
    .trim());

const sameVp = (a: Viewport, b: Viewport) =>
  a.zoom === b.zoom && a.panX === b.panX && a.panY === b.panY;

export class PdfDrawer implements Drawer {
  private preview: ImageBitmap | null = null;
  private crisp: { canvas: HTMLCanvasElement; vp: Viewport; view: Size } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private task: RenderTask | null = null;
  private disposed = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private page: PageAssets,
    private pdfPage: PDFPageProxy | null,
    private onDirty: () => void,
  ) {
    if (page.preview)
      void loadBitmap(page.preview).then((b) => {
        this.preview = b;
        if (!this.disposed) onDirty();
      });
  }

  draw(vp: Viewport, view: Size) {
    const { ctx } = prepare(this.canvas, view);
    const W = this.page.w * vp.zoom;
    const H = this.page.h * vp.zoom;
    ctx.fillStyle = paper();
    ctx.fillRect(vp.panX, vp.panY, W, H);
    if (this.preview) ctx.drawImage(this.preview, vp.panX, vp.panY, W, H);
    const c = this.crisp;
    if (c) {
      const s = vp.zoom / c.vp.zoom;
      ctx.drawImage(
        c.canvas,
        vp.panX - c.vp.panX * s,
        vp.panY - c.vp.panY * s,
        c.view.w * s,
        c.view.h * s,
      );
    }
    if (!this.pdfPage || (c && sameVp(c.vp, vp) && c.view.w === view.w && c.view.h === view.h))
      return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.renderCrisp({ ...vp }, { ...view }), c ? 150 : 0);
  }

  private async renderCrisp(vp: Viewport, view: Size) {
    if (this.disposed || !this.pdfPage) return;
    this.task?.cancel();
    const dpr = window.devicePixelRatio || 1;
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.round(view.w * dpr));
    off.height = Math.max(1, Math.round(view.h * dpr));
    // Unit scale: page units are PDF points, and the viewer's zoom is CSS px per point.
    const viewport = this.pdfPage.getViewport({
      scale: vp.zoom * dpr,
      offsetX: vp.panX * dpr,
      offsetY: vp.panY * dpr,
    });
    // Transparent: the paper is drawn underneath, so the surround keeps its color.
    const task = this.pdfPage.render({
      canvas: off,
      canvasContext: off.getContext('2d')!,
      viewport,
      background: 'transparent',
    });
    this.task = task;
    try {
      await task.promise;
      if (this.disposed || this.task !== task) return;
      this.crisp = { canvas: off, vp, view };
      this.onDirty();
    } catch {
      /* cancelled by a newer render */
    }
  }

  dispose() {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.task?.cancel();
  }
}
