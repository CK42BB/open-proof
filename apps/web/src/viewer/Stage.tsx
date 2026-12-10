// SPDX-License-Identifier: AGPL-3.0-only
// The Stage: one page of artwork, its viewport, and the annotation layer (PRD §6.5, §8.7).
// Geometry is normalized (ADR 0009): pins and shapes are stored as fractions of the page and
// drawn in page units, so they line up at any zoom and on any rendition.
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import {
  clampPan,
  fit,
  normToPage,
  pageToNorm,
  pageToScreen,
  screenToPage,
  zoomAt,
  type CanvasBackground,
  type NormPt,
  type PageAssets,
  type Shape,
  type Size,
  type Thread,
  type Viewport,
} from '@opensuite/proof-shared';
import { Check, Lock } from 'lucide-react';
import { t } from '../lib/i18n';
import { ImageDrawer, PdfDrawer, type Drawer } from './renderers';
import type { PDFPageProxy } from './pdf';
import { ShapeSvg } from './ShapeSvg';
import {
  begin,
  crosshairEnter,
  crosshairMove,
  crosshairPreview,
  crosshairStart,
  DRAW_TOOLS,
  extend,
  finish,
  type Crosshair,
  type Draft,
  type Tool,
} from './tools';

export interface StageController {
  fit(): void;
  zoomBy(factor: number): void;
  /** 100%: one CSS pixel per image pixel, or 96 dpi for PDF pages. */
  actualSize(): void;
  center(at: NormPt): void;
  viewport(): Viewport;
}

export interface StageProps {
  ref?: Ref<StageController>;
  assets: PageAssets;
  kind: 'image' | 'pdf' | 'video';
  pdfPage: PDFPageProxy | null;
  pageIndex: number;
  pageLabel: string;
  background: CanvasBackground;
  tool: Tool;
  color: number;
  canComment: boolean;
  threads: Thread[];
  selected: string | null;
  onSelect: (id: string) => void;
  draft: Draft | null;
  onDraft: (d: Draft | null) => void;
  onViewport: (vp: Viewport) => void;
  /** Rendered beside the draft's pin. */
  composer: ReactNode;
  /** Video: the playing element, laid over the poster at page size and moved with the viewport. */
  media?: HTMLMediaElement | null;
}

const unitZoom = (kind: 'image' | 'pdf' | 'video') => (kind === 'pdf' ? 96 / 72 : 1);

export function Stage(props: StageProps) {
  const {
    ref,
    assets,
    kind,
    pdfPage,
    pageIndex,
    pageLabel,
    background,
    tool,
    color,
    canComment,
    threads,
    selected,
    onSelect,
    draft,
    onDraft,
    onViewport,
    composer,
    media,
  } = props;
  const mediaSlot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const slot = mediaSlot.current;
    if (!slot || !media) return;
    slot.appendChild(media);
    return () => {
      if (media.parentElement === slot) slot.removeChild(media);
    };
  }, [media]);
  const page: Size = useMemo(() => ({ w: assets.w, h: assets.h }), [assets.w, assets.h]);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<Size>({ w: 0, h: 0 });
  const [vp, setVpState] = useState<Viewport>({ zoom: 1, panX: 0, panY: 0 });
  const vpRef = useRef(vp);
  const fitted = useRef<string>('');
  const [crosshair, setCrosshair] = useState<Crosshair | null>(null);
  const [preview, setPreview] = useState<Shape | null>(null);
  const gesture = useRef<{ start: NormPt; shape: Shape | null } | null>(null);
  const pan = useRef<{ x: number; y: number; vp: Viewport } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; vp: Viewport; mid: { x: number; y: number } } | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);

  const setVp = useCallback(
    (next: Viewport) => {
      const v = view.w ? clampPan(next, page, view) : next;
      vpRef.current = v;
      setVpState(v);
      onViewport(v);
    },
    [onViewport, page, view],
  );

  // Measure the stage.
  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setView({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setView({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit when the page (or the stage size, before the first interaction) changes.
  useEffect(() => {
    if (!view.w || !view.h) return;
    const key = `${pageIndex}:${page.w}x${page.h}`;
    if (fitted.current === key) return;
    fitted.current = key;
    setVp(fit(page, view));
  }, [page, pageIndex, setVp, view]);

  // Renderer for this page.
  const drawer = useRef<Drawer | null>(null);
  const frame = useRef(0);
  const redraw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      if (drawer.current && view.w) drawer.current.draw(vpRef.current, view);
    });
  }, [view]);
  useEffect(() => {
    const c = canvas.current!;
    drawer.current =
      kind === 'pdf'
        ? new PdfDrawer(c, assets, pdfPage, redraw)
        : new ImageDrawer(c, assets, redraw);
    redraw();
    return () => {
      drawer.current?.dispose();
      drawer.current = null;
    };
  }, [assets, kind, pdfPage, redraw]);
  useEffect(redraw, [vp, view, redraw]);

  const ctl: StageController = useMemo(
    () => ({
      fit: () => setVp(fit(page, view)),
      zoomBy: (f) => setVp(zoomAt(vpRef.current, f, { x: view.w / 2, y: view.h / 2 })),
      actualSize: () =>
        setVp(
          zoomAt(vpRef.current, unitZoom(kind) / vpRef.current.zoom, {
            x: view.w / 2,
            y: view.h / 2,
          }),
        ),
      center: (at) => {
        const p = normToPage(at, page);
        const z = vpRef.current.zoom;
        setVp({ zoom: z, panX: view.w / 2 - p.x * z, panY: view.h / 2 - p.y * z });
      },
      viewport: () => vpRef.current,
    }),
    [kind, page, setVp, view],
  );
  useImperativeHandle(ref, () => ctl, [ctl]);

  // Bring a selected pin into view.
  useEffect(() => {
    const th = threads.find((x) => x.id === selected);
    if (!th?.at || !view.w) return;
    const s = pageToScreen(vpRef.current, normToPage(th.at, page));
    if (s.x < 40 || s.y < 40 || s.x > view.w - 40 || s.y > view.h - 40) ctl.center(th.at);
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const toNorm = (e: { clientX: number; clientY: number }): NormPt => {
    const r = box.current!.getBoundingClientRect();
    return pageToNorm(
      screenToPage(vpRef.current, { x: e.clientX - r.left, y: e.clientY - r.top }),
      page,
    );
  };

  // Wheel: Ctrl/⌘ or pinch zooms around the cursor; plain wheel pans.
  useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const v = vpRef.current;
      if (e.ctrlKey || e.metaKey) {
        setVp(
          zoomAt(v, Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top }),
        );
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        setVp({ ...v, panX: v.panX - e.deltaX * k, panY: v.panY - e.deltaY * k });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setVp]);

  const drawing = canComment && DRAW_TOOLS.includes(tool) && !spaceDown;

  function onPointerDown(e: React.PointerEvent) {
    box.current!.focus({ preventScroll: true });
    if (tool === 'highlight' && e.button === 0 && !spaceDown && e.pointerType === 'mouse') return; // text selection
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (pointers.current.size === 2) {
      // Two fingers: pinch-zoom around their midpoint; cancel any shape in progress.
      gesture.current = null;
      setPreview(null);
      const [a, b] = [...pointers.current.values()];
      const r = box.current!.getBoundingClientRect();
      pinch.current = {
        d: Math.hypot(a!.x - b!.x, a!.y - b!.y),
        vp: vpRef.current,
        mid: { x: (a!.x + b!.x) / 2 - r.left, y: (a!.y + b!.y) / 2 - r.top },
      };
      return;
    }
    if (e.button === 1 || !drawing || tool === 'hand') {
      pan.current = { x: e.clientX, y: e.clientY, vp: vpRef.current };
      return;
    }
    if (e.button !== 0) return;
    const p = toNorm(e);
    if (p.x < -0.05 || p.x > 1.05 || p.y < -0.05 || p.y > 1.05) return;
    onDraft(null);
    gesture.current = { start: p, shape: begin(tool, p) };
    setPreview(gesture.current.shape);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      setVp(zoomAt(pinch.current.vp, d / pinch.current.d, pinch.current.mid));
      return;
    }
    if (pan.current) {
      const p = pan.current;
      setVp({ ...p.vp, panX: p.vp.panX + e.clientX - p.x, panY: p.vp.panY + e.clientY - p.y });
      return;
    }
    if (gesture.current?.shape) {
      gesture.current.shape = extend(gesture.current.shape, toNorm(e));
      setPreview(gesture.current.shape);
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pan.current) {
      pan.current = null;
      return;
    }
    const g = gesture.current;
    gesture.current = null;
    setPreview(null);
    if (g) onDraft(finish(pageIndex, g.start, g.shape));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.target !== box.current) return;
    const v = vpRef.current;
    if (crosshair) {
      const dirs: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      if (dirs[e.key]) {
        e.preventDefault();
        setCrosshair(crosshairMove(crosshair, dirs[e.key]![0], dirs[e.key]![1], e.shiftKey));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const r = crosshairEnter(crosshair, tool, pageIndex);
        setCrosshair(r.crosshair);
        if (r.draft) onDraft(r.draft);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setCrosshair(null);
        return;
      }
    }
    if (e.key === 'Enter' && canComment && DRAW_TOOLS.includes(tool)) {
      e.preventDefault();
      onDraft(null);
      const c = pageToNorm(screenToPage(vpRef.current, { x: view.w / 2, y: view.h / 2 }), page);
      const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
      setCrosshair({ ...crosshairStart(), pos: { x: clamp01(c.x), y: clamp01(c.y) } });
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      setSpaceDown(true);
      return;
    }
    const step = { x: view.w * 0.1, y: view.h * 0.1 };
    const keys: Record<string, () => void> = {
      '0': () => ctl.fit(),
      '1': () => ctl.actualSize(),
      '+': () => ctl.zoomBy(1.25),
      '=': () => ctl.zoomBy(1.25),
      '-': () => ctl.zoomBy(0.8),
      ArrowLeft: () => setVp({ ...v, panX: v.panX + step.x }),
      ArrowRight: () => setVp({ ...v, panX: v.panX - step.x }),
      ArrowUp: () => setVp({ ...v, panY: v.panY + step.y }),
      ArrowDown: () => setVp({ ...v, panY: v.panY - step.y }),
    };
    if (keys[e.key] && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      keys[e.key]!();
    }
  }

  // Text selection → highlight comment (PDF text layer).
  const onTextSelected = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !box.current) return;
    const quote = sel.toString().trim();
    if (!quote) return;
    const r = box.current.getBoundingClientRect();
    const rects = [...sel.getRangeAt(0).getClientRects()]
      .filter((c) => c.width > 1 && c.height > 1)
      .slice(0, 200)
      .map((c) => ({
        a: pageToNorm(screenToPage(vpRef.current, { x: c.left - r.left, y: c.top - r.top }), page),
        b: pageToNorm(
          screenToPage(vpRef.current, { x: c.right - r.left, y: c.bottom - r.top }),
          page,
        ),
      }));
    if (!rects.length) return;
    const shape: Shape = { type: 'highlight', rects, quote: quote.slice(0, 2000) };
    sel.removeAllRanges();
    onDraft(finish(pageIndex, rects[0]!.a, shape));
  }, [onDraft, page, pageIndex]);

  // viewBox: the visible window of the page, in page units.
  const viewBox = view.w
    ? `${-vp.panX / vp.zoom} ${-vp.panY / vp.zoom} ${view.w / vp.zoom} ${view.h / vp.zoom}`
    : `0 0 ${page.w} ${page.h}`;
  const overlayVars = {
    '--z': vp.zoom,
    '--px': vp.panX,
    '--py': vp.panY,
    '--pw': page.w,
    '--ph': page.h,
    '--zw': page.w * vp.zoom,
  } as CSSProperties;

  const crossShape = crosshair ? crosshairPreview(crosshair, tool) : null;
  const draftHere = draft && draft.page === pageIndex ? draft : null;
  const composerPos = draftHere ? pageToScreen(vp, normToPage(draftHere.at, page)) : null;
  const percent = Math.round((vp.zoom / unitZoom(kind)) * 100);

  return (
    <div
      ref={box}
      className={`stage bg-${background} tool-${spaceDown ? 'hand' : tool}${drawing ? ' drawing' : ''}`}
      tabIndex={0}
      role="application"
      aria-roledescription={t('artwork viewer')}
      aria-label={t(
        '{page}, zoom {pct}%. Press Enter to place a comment with the keyboard; the comments list has every comment.',
        {
          page: pageLabel,
          pct: percent,
        },
      )}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => e.key === ' ' && setSpaceDown(false)}
      onBlur={() => setSpaceDown(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      style={overlayVars}
      data-zoom={vp.zoom}
      data-pan-x={vp.panX}
      data-pan-y={vp.panY}
      data-page-w={page.w}
      data-page-h={page.h}
    >
      <canvas ref={canvas} className="stage-canvas" aria-hidden="true" />
      {kind === 'video' && <div ref={mediaSlot} className="stage-media" aria-hidden="true" />}
      <span className="sr-only" role="status">
        {crosshair
          ? crosshair.first
            ? t(
                'First corner set. Move to the opposite corner and press Enter. Now at {x}% across, {y}% down.',
                {
                  x: Math.round(crosshair.pos.x * 100),
                  y: Math.round(crosshair.pos.y * 100),
                },
              )
            : t(
                'Crosshair at {x}% across, {y}% down. Arrow keys move it, Shift moves faster, Enter places, Escape cancels.',
                {
                  x: Math.round(crosshair.pos.x * 100),
                  y: Math.round(crosshair.pos.y * 100),
                },
              )
          : ''}
      </span>
      {kind === 'pdf' && tool === 'highlight' && pdfPage && (
        <TextLayerView pdfPage={pdfPage} vp={vp} onSelected={onTextSelected} />
      )}
      <svg className="stage-svg" viewBox={viewBox} preserveAspectRatio="none" aria-hidden="true">
        <Shapes threads={threads} selected={selected} page={page} zoom={vp.zoom} />
        {(preview || draftHere?.shape || crossShape) && (
          <ShapeSvg
            shape={(preview ?? crossShape ?? draftHere!.shape)!}
            page={page}
            zoom={vp.zoom}
            color={color}
            className="draft"
          />
        )}
      </svg>
      <div className="stage-pins">
        <Pins threads={threads} selected={selected} onSelect={onSelect} />
        {draftHere && (
          <span
            className={`pin pin-draft c-${color}`}
            style={{ '--nx': draftHere.at.x, '--ny': draftHere.at.y } as CSSProperties}
            aria-hidden="true"
          >
            +
          </span>
        )}
        {crosshair && (
          <span
            className="crosshair"
            style={{ '--nx': crosshair.pos.x, '--ny': crosshair.pos.y } as CSSProperties}
            aria-hidden="true"
          />
        )}
      </div>
      {composerPos && composer && (
        <div
          className="composer-anchor"
          style={{
            left: Math.min(Math.max(8, composerPos.x + 18), Math.max(8, view.w - 340)),
            top: Math.min(Math.max(8, composerPos.y - 12), Math.max(8, view.h - 260)),
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {composer}
        </div>
      )}
      <Minimap assets={assets} vp={vp} view={view} page={page} onCenter={ctl.center} />
    </div>
  );
}

/** Every thread's shape, memoized: panning only changes the SVG viewBox. */
const Shapes = memo(function Shapes({
  threads,
  selected,
  page,
  zoom,
}: {
  threads: Thread[];
  selected: string | null;
  page: Size;
  zoom: number;
}) {
  // Arrowheads depend on zoom; round it so small zoom steps don't redraw everything.
  const z = Math.round(zoom * 1000) / 1000;
  return (
    <>
      {threads.map((th) =>
        th.shape ? (
          <ShapeSvg
            key={th.id}
            shape={th.shape}
            page={page}
            zoom={z}
            color={th.color}
            className={[
              th.id === selected ? 'selected' : '',
              th.ghost ? 'ghost' : '',
              th.visibility === 'internal' ? 'internal' : '',
              th.status === 'resolved' ? 'resolved' : '',
            ].join(' ')}
          />
        ) : null,
      )}
    </>
  );
});

const Pins = memo(function Pins({
  threads,
  selected,
  onSelect,
}: {
  threads: Thread[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <>
      {threads.map((th) =>
        th.at ? (
          <button
            key={th.id}
            type="button"
            className={`pin c-${th.color}${th.id === selected ? ' selected' : ''}${th.ghost ? ' ghost' : ''}${th.visibility === 'internal' ? ' internal' : ''}${th.status === 'resolved' ? ' resolved' : ''}`}
            style={{ '--nx': th.at.x, '--ny': th.at.y } as CSSProperties}
            aria-pressed={th.id === selected}
            data-id={th.id}
            aria-label={t('Comment {n}, {status}: {text}', {
              n: th.number,
              status: th.status === 'open' ? t('open') : t('resolved'),
              text: (th.comments[0]?.body || t('deleted')).slice(0, 80),
            })
              .concat(th.visibility === 'internal' ? ` (${t('internal')})` : '')
              .concat(th.ghost ? ` (${t('carried from the previous version')})` : '')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onSelect(th.id)}
            // Escape hides the preview without moving focus (WCAG 1.4.13).
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.currentTarget.dataset.hidePreview = '';
            }}
            onBlur={(e) => delete e.currentTarget.dataset.hidePreview}
            onPointerLeave={(e) => delete e.currentTarget.dataset.hidePreview}
          >
            {th.number}
            {th.visibility === 'internal' && (
              <Lock size={10} strokeWidth={2.5} aria-hidden="true" />
            )}
            {th.status === 'resolved' && <Check size={10} strokeWidth={3} aria-hidden="true" />}
            {/* PRD V-6: the comment on hover or keyboard focus (the label already says it). */}
            {th.comments[0]?.body && (
              <span className="pin-preview" aria-hidden="true">
                {previewText(th.comments[0].body)}
              </span>
            )}
          </button>
        ) : null,
      )}
    </>
  );
});

function Minimap({
  assets,
  vp,
  view,
  page,
  onCenter,
}: {
  assets: PageAssets;
  vp: Viewport;
  view: Size;
  page: Size;
  onCenter: (at: NormPt) => void;
}) {
  if (!view.w || !assets.thumb) return null;
  const f = fit(page, view);
  if (vp.zoom < f.zoom * 4) return null; // only when zoomed in past 400% of fit
  const a = pageToNorm(screenToPage(vp, { x: 0, y: 0 }), page);
  const b = pageToNorm(screenToPage(vp, { x: view.w, y: view.h }), page);
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  return (
    <div
      className="minimap"
      style={{ aspectRatio: `${page.w} / ${page.h}` }}
      onPointerDown={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        onCenter({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
      }}
      aria-hidden="true"
    >
      <img src={assets.thumb} alt="" draggable={false} />
      <span
        className="minimap-view"
        style={{
          left: `${clamp(a.x) * 100}%`,
          top: `${clamp(a.y) * 100}%`,
          width: `${(clamp(b.x) - clamp(a.x)) * 100}%`,
          height: `${(clamp(b.y) - clamp(a.y)) * 100}%`,
        }}
      />
    </div>
  );
}

/** pdf.js text layer, for selecting text to highlight. Re-rendered when the zoom settles. */
function TextLayerView({
  pdfPage,
  vp,
  onSelected,
}: {
  pdfPage: PDFPageProxy;
  vp: Viewport;
  onSelected: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(vp.zoom);
  useEffect(() => {
    const id = setTimeout(() => setScale(vp.zoom), 150);
    return () => clearTimeout(id);
  }, [vp.zoom]);
  useEffect(() => {
    const container = el.current!;
    container.replaceChildren();
    let cancelled = false;
    void import('./pdf').then(({ TextLayer }) => {
      if (cancelled) return;
      const layer = new TextLayer({
        textContentSource: pdfPage.streamTextContent(),
        container,
        viewport: pdfPage.getViewport({ scale }),
      });
      void layer.render().catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [pdfPage, scale]);
  const k = vp.zoom / scale;
  return (
    <div
      ref={el}
      className="textLayer"
      style={
        {
          '--total-scale-factor': scale,
          transform: `translate(${vp.panX}px, ${vp.panY}px) scale(${k})`,
        } as CSSProperties
      }
      onPointerUp={() => setTimeout(onSelected, 0)}
      onKeyUp={(e) => e.shiftKey && onSelected()}
    />
  );
}

/** A pin preview's text: formatting marks removed, at most 140 characters. */
function previewText(body: string) {
  const plain = body
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1')
    .replace(/(\*\*|\*|`)/g, '')
    .replace(/^\s*[-*] /gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 140 ? `${plain.slice(0, 140)}…` : plain;
}
