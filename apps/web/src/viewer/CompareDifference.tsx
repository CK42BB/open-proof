// SPDX-License-Identifier: AGPL-3.0-only
// Compare → Difference (PRD X-3). Both versions' previews are drawn at the same size (the
// newer one's preview, at most 2,048 px), compared pixel by pixel in a worker, and shown as a
// heatmap: unchanged pixels in dimmed gray, changed ones in a highlight color from the tokens.
// The list of changed areas is the keyboard and screen-reader equivalent of the heatmap.
import { useEffect, useRef, useState } from 'react';
import type { PageAssets, Size, Version, Viewport } from '@opensuite/proof-shared';
import { plural, t } from '../lib/i18n';
import {
  changedShare,
  diffSize,
  positionOf,
  prepare as preparePixels,
  runDiff,
  thresholdFor,
  type DiffResult,
  type Position,
  type Region,
  type Rgb,
} from '../lib/pixelDiff';
import { Alert, Spinner } from '../components/ui';
import { loadBitmap, prepare } from './renderers';
import type { DiffRequest, DiffResponse } from './diff.worker';

// ----- Engine: a worker, or the same functions on the main thread if workers fail -----

interface Engine {
  load(a: Uint8ClampedArray, b: Uint8ClampedArray, base: 'a' | 'b', w: number, h: number): void;
  run(threshold: number, color: Rgb): Promise<DiffResult>;
  dispose(): void;
}

function workerEngine(): Engine | null {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./diff.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  let next = 0;
  const waiting = new Map<number, (r: DiffResult) => void>();
  worker.onmessage = (e: MessageEvent<DiffResponse>) => {
    const m = e.data;
    if (m.type !== 'result') return;
    waiting.get(m.id)?.({ ...m, pixels: new Uint8ClampedArray(m.pixels) });
    waiting.delete(m.id);
  };
  const post = (m: DiffRequest, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
  return {
    load(a, b, base, w, h) {
      const ab = a.buffer as ArrayBuffer;
      const bb = b.buffer as ArrayBuffer;
      post({ type: 'load', a: ab, b: bb, base, w, h }, [ab, bb]);
    },
    run(threshold, color) {
      const id = ++next;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        post({ type: 'run', id, threshold, color });
      });
    },
    dispose: () => worker.terminate(),
  };
}

function inlineEngine(): Engine {
  let state: { delta: Uint8Array; gray: Uint8Array; w: number; h: number } | null = null;
  return {
    load(a, b, base, w, h) {
      state = { ...preparePixels(a, b, base === 'a' ? a : b, w, h), w, h };
    },
    run: (threshold, color) =>
      new Promise((resolve) =>
        setTimeout(() => {
          if (state) resolve(runDiff(state.delta, state.gray, state.w, state.h, threshold, color));
        }, 0),
      ),
    dispose: () => (state = null),
  };
}

const css = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A color token as RGB, resolved by the browser (any CSS color syntax works). */
function tokenRgb(name: string): Rgb {
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = css(name);
  ctx.fillRect(0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  return [d[0]!, d[1]!, d[2]!];
}

/** Draw a preview at the working size on the paper color and read its pixels. */
function pixelsOf(bmp: ImageBitmap, size: Size) {
  const c = document.createElement('canvas');
  c.width = size.w;
  c.height = size.h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = css('--viewer-white');
  ctx.fillRect(0, 0, size.w, size.h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, size.w, size.h);
  return ctx.getImageData(0, 0, size.w, size.h).data;
}

export interface Difference {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** The heatmap at working size, ready to draw. */
  image: HTMLCanvasElement | null;
  changed: number;
  total: number;
  regions: Region[];
  moreRegions: number;
  /** A newer sensitivity is being applied. */
  busy: boolean;
}

const IDLE: Difference = {
  status: 'idle',
  image: null,
  changed: 0,
  total: 0,
  regions: [],
  moreRegions: 0,
  busy: false,
};

/** Highlight color for changed pixels. Annotation colors are made to stand out on artwork. */
const HIGHLIGHT = '--annotation-1';

export function useDifference({
  enabled,
  pageA,
  pageB,
  newer,
  sensitivity,
  attempt,
}: {
  enabled: boolean;
  pageA: PageAssets | undefined;
  pageB: PageAssets | undefined;
  newer: 'a' | 'b';
  sensitivity: number;
  attempt: number;
}): Difference {
  const [state, setState] = useState<Difference>(IDLE);
  const [engine, setEngine] = useState<Engine | null>(null);
  const urlA = enabled ? pageA?.preview : undefined;
  const urlB = enabled ? pageB?.preview : undefined;

  // Load both previews and hand their pixels to the engine.
  useEffect(() => {
    if (!enabled) {
      setState(IDLE);
      return;
    }
    if (!urlA || !urlB) {
      setState({ ...IDLE, status: 'error' });
      return;
    }
    let cancelled = false;
    let made: Engine | null = null;
    setState({ ...IDLE, status: 'loading' });
    setEngine(null);
    void Promise.all([loadBitmap(urlA), loadBitmap(urlB)]).then(([a, b]) => {
      if (cancelled) return;
      if (!a || !b) {
        setState({ ...IDLE, status: 'error' });
        return;
      }
      const base = newer === 'a' ? a : b;
      const size = diffSize(base.width, base.height);
      made = workerEngine() ?? inlineEngine();
      made.load(pixelsOf(a, size), pixelsOf(b, size), newer, size.w, size.h);
      setEngine(made);
    });
    return () => {
      cancelled = true;
      made?.dispose();
    };
  }, [enabled, urlA, urlB, newer, attempt]);

  // Apply the sensitivity, a moment after the slider settles.
  useEffect(() => {
    if (!engine) return;
    let cancelled = false;
    setState((s) => ({ ...s, busy: true }));
    const timer = setTimeout(() => {
      void engine.run(thresholdFor(sensitivity), tokenRgb(HIGHLIGHT)).then((r) => {
        if (cancelled) return;
        const c = document.createElement('canvas');
        c.width = r.w;
        c.height = r.h;
        const data = new ImageData(r.w, r.h);
        data.data.set(r.pixels);
        c.getContext('2d')!.putImageData(data, 0, 0);
        setState({
          status: 'ready',
          image: c,
          changed: r.changed,
          total: r.total,
          regions: r.regions,
          moreRegions: r.moreRegions,
          busy: false,
        });
      });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [engine, sensitivity]);

  return state;
}

/** The heatmap drawn at the newer page's viewport, with numbered outlines of changed areas. */
export function DiffLayer({
  diff,
  page,
  vp,
  view,
  selected,
}: {
  diff: Difference;
  page: Size;
  vp: Viewport | null;
  view: Size | null;
  selected: number | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !vp || !view || !diff.image) return;
    const { ctx, dpr } = prepare(canvas, view);
    const W = page.w * vp.zoom;
    const H = page.h * vp.zoom;
    ctx.imageSmoothingEnabled = (W * dpr) / diff.image.width < 2;
    ctx.drawImage(diff.image, vp.panX, vp.panY, W, H);
    // Outlines in black and white so they read on any artwork, never by color alone.
    const dark = css('--viewer-black');
    const light = css('--viewer-white');
    ctx.font = `600 12px ${css('--font-sans')}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    diff.regions.forEach((r, i) => {
      const on = i === selected;
      const x = vp.panX + r.x * W - 3;
      const y = vp.panY + r.y * H - 3;
      const w = r.w * W + 6;
      const h = r.h * H + 6;
      ctx.setLineDash([]);
      ctx.lineWidth = on ? 5 : 3;
      ctx.strokeStyle = dark;
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash(on ? [] : [4, 3]);
      ctx.lineWidth = on ? 2 : 1.5;
      ctx.strokeStyle = light;
      ctx.strokeRect(x, y, w, h);
      const label = String(i + 1);
      const lw = Math.max(18, ctx.measureText(label).width + 8);
      ctx.fillStyle = on ? light : dark;
      ctx.fillRect(x, y - 18, lw, 18);
      ctx.fillStyle = on ? dark : light;
      ctx.fillText(label, x + lw / 2, y - 9);
    });
  }, [diff, page, vp, view, selected]);
  return <canvas ref={ref} className="compare-canvas" aria-hidden="true" />;
}

const POSITIONS: Record<Position, () => string> = {
  'top-left': () => t('top left'),
  top: () => t('top'),
  'top-right': () => t('top right'),
  left: () => t('left'),
  middle: () => t('middle'),
  right: () => t('right'),
  'bottom-left': () => t('bottom left'),
  bottom: () => t('bottom'),
  'bottom-right': () => t('bottom right'),
};

/** "Area 2: top left, about 4% of the page". */
export function regionLabel(r: Region, i: number, image: boolean) {
  const pct = Math.round(r.w * r.h * 100);
  const where = POSITIONS[positionOf(r)]();
  if (pct < 1)
    return image
      ? t('Area {n}: {where}, under 1% of the image', { n: i + 1, where })
      : t('Area {n}: {where}, under 1% of the page', { n: i + 1, where });
  return image
    ? t('Area {n}: {where}, about {pct}% of the image', { n: i + 1, where, pct })
    : t('Area {n}: {where}, about {pct}% of the page', { n: i + 1, where, pct });
}

/** The plain-language summary, also announced to screen readers. */
export function differenceSummary(diff: Difference, image: boolean) {
  const share = changedShare(diff.changed, diff.total);
  if (share.kind === 'none') return t('No visible changes at this sensitivity.');
  if (share.kind === 'tiny')
    return image ? t('Less than 1% of the image changed.') : t('Less than 1% of the page changed.');
  return image
    ? t('About {n}% of the image changed.', { n: share.percent })
    : t('About {n}% of the page changed.', { n: share.percent });
}

const sizeText = (p: Size, v: Version) =>
  v.viewer === 'pdf'
    ? t('{w} × {h} pt', { w: Math.round(p.w), h: Math.round(p.h) })
    : t('{w} × {h} px', { w: Math.round(p.w), h: Math.round(p.h) });

export function DifferencePanel({
  diff,
  older,
  newer,
  pageOlder,
  pageNewer,
  sensitivity,
  onSensitivity,
  selected,
  onSelect,
  onRetry,
}: {
  diff: Difference;
  older: Version;
  newer: Version;
  pageOlder: Size;
  pageNewer: Size;
  sensitivity: number;
  onSensitivity: (n: number) => void;
  selected: number | null;
  onSelect: (i: number) => void;
  onRetry: () => void;
}) {
  const image = newer.viewer !== 'pdf';
  const resized =
    Math.round(pageOlder.w) !== Math.round(pageNewer.w) ||
    Math.round(pageOlder.h) !== Math.round(pageNewer.h);
  return (
    <aside className="compare-list" aria-labelledby="diff-heading">
      <h2 id="diff-heading" className="compare-list-title">
        {t('Difference')}
      </h2>
      <p className="small muted">
        {t('Changes between version {a} and version {b}, shown on version {b} in gray.', {
          a: older.number,
          b: newer.number,
        })}
      </p>
      <div className="diff-legend small" aria-hidden="true">
        <span className="diff-swatch" /> {t('Changed')}
        <span className="diff-swatch unchanged" /> {t('Unchanged')}
      </div>
      <label className="compare-field small">
        <span>{t('Sensitivity')}</span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={sensitivity}
          aria-describedby="diff-sensitivity-hint"
          aria-valuetext={t('{n}%', { n: sensitivity })}
          onChange={(e) => onSensitivity(Number(e.target.value))}
        />
        <span className="tabular">{t('{n}%', { n: sensitivity })}</span>
      </label>
      <p id="diff-sensitivity-hint" className="small muted">
        {t('Higher sensitivity shows smaller changes, such as faint color shifts.')}
      </p>
      {resized && (
        <p className="compare-list-note small">
          {t(
            'Version {old} ({oldSize}) and version {new} ({newSize}) are different sizes, so version {old} was scaled to match before comparing.',
            {
              old: older.number,
              new: newer.number,
              oldSize: sizeText(pageOlder, older),
              newSize: sizeText(pageNewer, newer),
            },
          )}
        </p>
      )}
      {newer.viewer === 'video' && (
        <p className="compare-list-note small">
          {t('For video, this compares the poster frame of each version.')}
        </p>
      )}
      {diff.status === 'loading' && <Spinner label={t('Finding differences…')} />}
      <p role="status" className="compare-summary" aria-busy={diff.busy}>
        {diff.status === 'ready' ? differenceSummary(diff, image) : ''}
      </p>
      {diff.status === 'error' && (
        <Alert kind="error">
          {t('The previews could not be loaded, so there is nothing to compare yet.')}{' '}
          <button type="button" className="link-btn" onClick={onRetry}>
            {t('Try again')}
          </button>
        </Alert>
      )}
      {diff.status === 'ready' && diff.regions.length === 0 && (
        <p className="small muted">{t('Raise the sensitivity to look for smaller changes.')}</p>
      )}
      {diff.status === 'ready' && diff.regions.length > 0 && (
        <>
          <h3 id="diff-areas" className="compare-list-sub">
            {t('Changed areas ({n})', { n: diff.regions.length })}
          </h3>
          <ol className="change-list" aria-labelledby="diff-areas">
            {diff.regions.map((r, i) => (
              <li key={`${r.x}:${r.y}:${i}`}>
                <button
                  type="button"
                  className="change-item"
                  aria-current={selected === i ? 'true' : undefined}
                  onClick={() => onSelect(i)}
                >
                  {regionLabel(r, i, image)}
                </button>
              </li>
            ))}
          </ol>
          {diff.moreRegions > 0 && (
            <p className="small muted">
              {plural(
                diff.moreRegions,
                '1 smaller area is not listed.',
                '{n} smaller areas are not listed.',
              )}
            </p>
          )}
        </>
      )}
    </aside>
  );
}
