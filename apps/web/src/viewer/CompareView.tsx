// SPDX-License-Identifier: AGPL-3.0-only
// Compare two versions of a proof (PRD X-1 to X-4): side by side with synchronized zoom, pan
// and page; overlay with an opacity slider; swipe with a draggable divider; a per-pixel
// difference; and, for PDFs, the words that changed. Both sides use the raster previews and
// Deep Zoom tiles, so internal people and guests see the same thing.
// URL: /proofs/:id/compare?a=<id>&b=<id>&mode=side|overlay|swipe|difference|text&page=<1-based>
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Maximize, Minus, Plus } from 'lucide-react';
import {
  fit,
  zoomAt,
  type PageAssets,
  type Proof,
  type Size,
  type Version,
  type Viewport,
} from '@opensuite/proof-shared';
import { onEvent } from '../lib/realtime';
import { api, ApiError, errorMessage } from '../lib/api';
import { relativeTime } from '../lib/format';
import { t } from '../lib/i18n';
import { Alert, Spinner, useTitle } from '../components/ui';
import { NotFound } from '../pages/Home';
import {
  defaultPair,
  focusRect,
  isMode,
  mapViewport,
  modesFor,
  pagesFor,
  swipeKey,
  type CompareMode,
} from './compare';
import { DiffLayer, DifferencePanel, useDifference } from './CompareDifference';
import { TextMarks, TextPanel, useTextChanges, type Change } from './CompareText';
import { ImageDrawer, PdfDrawer, type Drawer } from './renderers';
import './viewer.css';
import './compare.css';

const MODE_LABELS: Record<CompareMode, () => string> = {
  side: () => t('Side by side'),
  overlay: () => t('Overlay'),
  swipe: () => t('Swipe'),
  difference: () => t('Difference'),
  text: () => t('Text changes'),
};

/** One canvas drawing one page of one version at a given viewport. */
function Layer({
  assets,
  kind,
  vp,
  view,
  style,
  className,
}: {
  assets: PageAssets;
  kind: 'image' | 'pdf';
  vp: Viewport | null;
  view: Size | null;
  style?: React.CSSProperties;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawer = useRef<Drawer | null>(null);
  const latest = useRef({ vp, view });
  latest.current = { vp, view };
  const redraw = useCallback(() => {
    const { vp: v, view: s } = latest.current;
    if (drawer.current && v && s) drawer.current.draw(v, s);
  }, []);
  useEffect(() => {
    if (!canvas.current) return;
    const d =
      kind === 'pdf'
        ? new PdfDrawer(canvas.current, assets, null, redraw)
        : new ImageDrawer(canvas.current, assets, redraw);
    drawer.current = d;
    redraw();
    return () => {
      d.dispose();
      drawer.current = null;
    };
  }, [assets, kind, redraw]);
  useEffect(redraw, [vp, view, redraw]);
  return (
    <canvas
      ref={canvas}
      className={`compare-canvas${className ? ` ${className}` : ''}`}
      style={style}
      aria-hidden="true"
    />
  );
}

/**
 * A pannable, zoomable surface. Gestures change the viewport of the surface's own page
 * (`page`), which the parent maps to the other side.
 */
function Surface({
  label,
  page,
  vp,
  onVp,
  onView,
  children,
}: {
  label: string;
  page: Size;
  vp: Viewport | null;
  onVp: (v: Viewport) => void;
  onView: (s: Size) => void;
  children: React.ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const latest = useRef({ vp, onVp, page });
  latest.current = { vp, onVp, page };

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const ro = new ResizeObserver(() => onView({ w: node.clientWidth, h: node.clientHeight }));
    ro.observe(node);
    onView({ w: node.clientWidth, h: node.clientHeight });
    return () => ro.disconnect();
  }, [onView]);

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      const { vp: v, onVp: set } = latest.current;
      if (!v) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey)
        set(zoomAt(v, Math.exp(-e.deltaY * 0.01), { x: e.clientX - r.left, y: e.clientY - r.top }));
      else set({ ...v, panX: v.panX - e.deltaX, panY: v.panY - e.deltaY });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  const drag = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      ref={el}
      className={`compare-surface bg-${background()}`}
      tabIndex={0}
      role="group"
      aria-label={label}
      aria-roledescription={t('Zoomable image')}
      aria-describedby="compare-keys"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('.swipe-handle')) return;
        drag.current = { x: e.clientX, y: e.clientY };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || !vp) return;
        onVp({ ...vp, panX: vp.panX + e.clientX - d.x, panY: vp.panY + e.clientY - d.y });
        drag.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onKeyDown={(e) => {
        if (!vp || !el.current) return;
        const step = e.shiftKey ? 200 : 40;
        const c = { x: el.current.clientWidth / 2, y: el.current.clientHeight / 2 };
        const moves: Record<string, [number, number]> = {
          ArrowLeft: [step, 0],
          ArrowRight: [-step, 0],
          ArrowUp: [0, step],
          ArrowDown: [0, -step],
        };
        const m = moves[e.key];
        if (m) onVp({ ...vp, panX: vp.panX + m[0], panY: vp.panY + m[1] });
        else if (e.key === '+' || e.key === '=') onVp(zoomAt(vp, 1.25, c));
        else if (e.key === '-') onVp(zoomAt(vp, 0.8, c));
        else if (e.key === '0')
          onVp(fit(page, { w: el.current.clientWidth, h: el.current.clientHeight }));
        else return;
        e.preventDefault();
      }}
    >
      {children}
    </div>
  );
}

/** The canvas surround the person chose in the viewer (neutral gray by default). */
const BACKGROUNDS = ['neutral-gray', 'dark-gray', 'black', 'white', 'checker'];
function background() {
  const v = localStorage.getItem('oproof.viewer.background');
  return v && BACKGROUNDS.includes(v) ? v : 'neutral-gray';
}

function versionLabel(v: Version) {
  return t('v{n} · {when}', { n: v.number, when: relativeTime(v.createdAt) });
}

export function CompareView() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const [proof, setProof] = useState<Proof | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [vpA, setVpA] = useState<Viewport | null>(null);
  const [viewA, setViewA] = useState<Size | null>(null);
  const [viewB, setViewB] = useState<Size | null>(null);
  const [opacity, setOpacity] = useState(50);
  const [swipe, setSwipe] = useState(0.5);
  const [announcement, setAnnouncement] = useState('');
  const [sensitivity, setSensitivity] = useState(90);
  const [diffAttempt, setDiffAttempt] = useState(0);
  const [textAttempt, setTextAttempt] = useState(0);
  const [selectedRegion, setSelectedRegion] = useState<number | null>(null);
  const [selectedChange, setSelectedChange] = useState<string | null>(null);
  /** Where to zoom once the page is on screen (from the lists of changes). */
  const [pendingFocus, setPendingFocus] = useState<{
    page: number;
    side: 'a' | 'b';
    rect: { x: number; y: number; w: number; h: number };
  } | null>(null);
  useTitle(proof ? t('Compare · {name}', { name: proof.name }) : t('Compare'));

  useEffect(() => {
    let cancelled = false;
    setError(null);
    Promise.all([
      api.get<Proof>(`/proofs/${id}`),
      api.get<{ items: Version[] }>(`/proofs/${id}/versions`),
    ])
      .then(([p, v]) => {
        if (cancelled) return;
        setProof(p);
        setVersions(v.items);
      })
      .catch((err) => !cancelled && setError(err));
    return () => {
      cancelled = true;
    };
  }, [id, attempt]);

  // A version finishing its preparation (or a new one) refreshes the pickers and panes.
  useEffect(
    () =>
      onEvent((ev) => {
        if (
          (ev.type === 'render.ready' ||
            ev.type === 'render.failed' ||
            ev.type === 'version.created') &&
          ev.data.version.proofId === id
        )
          setVersions((list) =>
            list.some((v) => v.id === ev.data.version.id)
              ? list.map((v) => (v.id === ev.data.version.id ? ev.data.version : v))
              : [ev.data.version, ...list].sort((x, y) => y.number - x.number),
          );
      }),
    [id],
  );

  const fallback = useMemo(
    () => defaultPair(versions, proof?.currentVersion?.id ?? null),
    [versions, proof],
  );
  const byId = (vid: string | null) => versions.find((v) => v.id === vid) ?? null;
  const a = byId(params.get('a')) ?? byId(fallback.a);
  const b = byId(params.get('b')) ?? byId(fallback.b);
  const kindOf = (v: Version | null) => (v?.viewer === 'pdf' ? 'pdf' : 'image');
  const available = modesFor(a?.viewer, b?.viewer);
  const asked = params.get('mode');
  const mode: CompareMode = isMode(asked) && available.includes(asked) ? asked : 'side';
  // Two panes for side by side and text changes; one for the rest.
  const sideLayout = mode === 'side' || mode === 'text';
  // Differences are always read from the older version to the newer one.
  const newerSide: 'a' | 'b' = (a?.number ?? 0) > (b?.number ?? 0) ? 'a' : 'b';
  const older = newerSide === 'a' ? b : a;
  const newer = newerSide === 'a' ? a : b;
  const pages = pagesFor(
    Math.max(0, Number(params.get('page') ?? 1) - 1),
    a?.pages.length ?? 0,
    b?.pages.length ?? 0,
  );
  const pageA = a?.pages[pages.a];
  const pageB = b?.pages[pages.b];
  const ready = a?.renderStatus === 'ready' && b?.renderStatus === 'ready' && pageA && pageB;

  const setParam = useCallback(
    (patch: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch)) {
            if (v === null) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  // Keep a and b in the URL so the view can be shared and reloaded.
  useEffect(() => {
    if (a && b && (params.get('a') !== a.id || params.get('b') !== b.id))
      setParam({ a: a.id, b: b.id });
  }, [a?.id, b?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fit A whenever what's shown or the view changes shape.
  // The pane's size is part of the key: switching side by side ↔ overlay/swipe changes it after
  // the mode does, and fitting to the old half-width pane left the image off to one side.
  const fitKey = `${a?.id}:${b?.id}:${pages.a}:${pages.b}:${mode}:${viewA?.w}x${viewA?.h}`;
  const fitted = useRef('');
  useEffect(() => {
    if (!pageA || !viewA || viewA.w === 0) return;
    if (fitted.current === fitKey && vpA) return;
    fitted.current = fitKey;
    setVpA(fit(pageA, viewA));
  }, [fitKey, pageA, viewA]); // eslint-disable-line react-hooks/exhaustive-deps

  // B's viewport follows A: same normalized centre, same displayed width.
  const bView = sideLayout ? viewB : viewA;
  const vpB = useMemo(
    () =>
      vpA && pageA && pageB && viewA && bView ? mapViewport(vpA, pageA, pageB, viewA, bView) : null,
    [vpA, pageA, pageB, viewA, bView],
  );
  const fromB = useCallback(
    (v: Viewport) => {
      if (pageA && pageB && viewA && viewB) setVpA(mapViewport(v, pageB, pageA, viewB, viewA));
    },
    [pageA, pageB, viewA, viewB],
  );

  const diff = useDifference({
    enabled: mode === 'difference' && !!ready,
    pageA,
    pageB,
    newer: newerSide,
    sensitivity,
    attempt: diffAttempt,
  });
  const text = useTextChanges({
    enabled: mode === 'text' && a?.renderStatus === 'ready' && b?.renderStatus === 'ready',
    older,
    newer,
    attempt: textAttempt,
  });
  // A new pair, page or result clears the selection.
  useEffect(() => setSelectedRegion(null), [diff.regions]);
  useEffect(() => setSelectedChange(null), [a?.id, b?.id, mode]);

  // Zoom to a change chosen from a list, after the page it's on is shown (and fitted).
  useEffect(() => {
    const f = pendingFocus;
    if (!f || f.page !== pages.page || !pageA || !pageB || !viewA || !bView) return;
    const view = f.side === 'a' ? viewA : bView;
    const page = f.side === 'a' ? pageA : pageB;
    const v = focusRect(f.rect, view, fit(page, view).zoom * 4, 0.75);
    setVpA(f.side === 'a' ? v : mapViewport(v, pageB, pageA, view, viewA));
    setPendingFocus(null);
  }, [pendingFocus, fitKey, viewA, bView]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectRegion = (i: number) => {
    const r = diff.regions[i];
    const page = newerSide === 'a' ? pageA : pageB;
    if (!r || !page) return;
    setSelectedRegion(i);
    setPendingFocus({
      page: pages.page,
      side: newerSide,
      rect: { x: r.x * page.w, y: r.y * page.h, w: r.w * page.w, h: r.h * page.h },
    });
  };
  const selectChange = (c: Change) => {
    setSelectedChange(c.key);
    if (c.page !== pages.page) setParam({ page: String(c.page + 1) });
    if (c.focus)
      setPendingFocus({
        page: c.page,
        side: c.focus.side === 'newer' ? newerSide : newerSide === 'a' ? 'b' : 'a',
        rect: c.focus.box,
      });
  };
  const textPage = text.pages.find((p) => p.page === pages.page);
  const selectedHunk =
    selectedChange && selectedChange.startsWith(`${pages.page}:`)
      ? Number(selectedChange.split(':')[1])
      : null;
  /** Text marks for one side, when that side shows the page being compared. */
  const marks = (side: 'a' | 'b', vp: Viewport | null) =>
    mode === 'text' && (side === 'a' ? pages.a : pages.b) === pages.page ? (
      <TextMarks
        page={textPage}
        side={side === newerSide ? 'newer' : 'older'}
        vp={vp}
        selected={Number.isNaN(selectedHunk) ? null : selectedHunk}
      />
    ) : null;

  const zoom = (factor: number) =>
    vpA && viewA && setVpA(zoomAt(vpA, factor, { x: viewA.w / 2, y: viewA.h / 2 }));
  const fitNow = () => pageA && viewA && setVpA(fit(pageA, viewA));

  const changeMode = (m: CompareMode) => {
    setParam({ mode: m === 'side' ? null : m });
    if (a && b)
      setAnnouncement(
        m === 'side'
          ? t('Side by side: version {a} and version {b}', { a: a.number, b: b.number })
          : m === 'overlay'
            ? t('Overlay: version {b} over version {a}', { a: a.number, b: b.number })
            : m === 'swipe'
              ? t('Swipe: version {a} on the left, version {b} on the right', {
                  a: a.number,
                  b: b.number,
                })
              : m === 'difference'
                ? t('Difference: pixels that changed from version {a} to version {b}', {
                    a: older!.number,
                    b: newer!.number,
                  })
                : t('Text changes: words that changed from version {a} to version {b}', {
                    a: older!.number,
                    b: newer!.number,
                  }),
      );
  };

  const swipeDrag = useRef(false);
  const swipeFromPointer = (clientX: number, host: HTMLElement | null) => {
    const r = host?.getBoundingClientRect();
    if (r && r.width > 0) setSwipe(Math.min(1, Math.max(0, (clientX - r.left) / r.width)));
  };
  const swipeHost = useRef<HTMLDivElement>(null);

  if (error instanceof ApiError && error.status === 404) return <NotFound />;
  if (error)
    return (
      <div className="page">
        <Alert kind="error">
          {errorMessage(error)}{' '}
          <button type="button" className="link-btn" onClick={() => setAttempt((n) => n + 1)}>
            {t('Try again')}
          </button>
        </Alert>
      </div>
    );
  if (!proof)
    return (
      <div className="boot">
        <Spinner label={t('Opening compare…')} />
      </div>
    );

  const back = `/proofs/${proof.id}${b ? `?v=${b.number}` : ''}`;
  const zoomPct =
    vpA && a ? Math.round((vpA.zoom / (a.viewer === 'pdf' ? 96 / 72 : 1)) * 100) : null;
  const picker = (side: 'a' | 'b', v: Version | null) => (
    <label className="row small compare-pick">
      <span className={`compare-tag tag-${side}`}>{side === 'a' ? 'A' : 'B'}</span>
      <span className="sr-only">
        {side === 'a' ? t('Version shown as A') : t('Version shown as B')}
      </span>
      <select
        className="version-select"
        value={v?.id ?? ''}
        onChange={(e) => setParam({ [side]: e.target.value })}
      >
        {versions.map((x) => (
          <option key={x.id} value={x.id}>
            {versionLabel(x)}
            {x.id === proof.currentVersion?.id ? ` (${t('current')})` : ''}
          </option>
        ))}
      </select>
    </label>
  );

  const notReady = (v: Version | null) =>
    v && v.renderStatus !== 'ready' ? (
      <Alert>
        {t('Version {n} is still being prepared. Try again in a moment.', { n: v.number })}
      </Alert>
    ) : null;

  return (
    <div className="viewer compare">
      <header className="viewer-bar compare-bar">
        <Link to={back} className="icon-btn" aria-label={t('Back to the proof')}>
          <ArrowLeft size={20} strokeWidth={1.75} />
        </Link>
        <h1 className="viewer-title truncate" title={proof.name}>
          {t('Compare: {name}', { name: proof.name })}
        </h1>
        {versions.length >= 2 && (
          <>
            {picker('a', a)}
            {picker('b', b)}
            <fieldset className="segmented" aria-label={t('Compare mode')}>
              {available.map((m) => (
                <label key={m} className={mode === m ? 'on' : ''}>
                  <input
                    type="radio"
                    name="compare-mode"
                    checked={mode === m}
                    onChange={() => changeMode(m)}
                  />
                  {MODE_LABELS[m]()}
                </label>
              ))}
            </fieldset>
            {mode === 'overlay' && (
              <label className="row small compare-opacity">
                <span>{t('Opacity of B')}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={opacity}
                  aria-valuetext={t('{n}%', { n: opacity })}
                  onChange={(e) => setOpacity(Number(e.target.value))}
                />
                <span className="tabular">{t('{n}%', { n: opacity })}</span>
              </label>
            )}
          </>
        )}
        <span className="grow" />
        {pages.pageCount > 1 && (
          <div className="pager row" role="group" aria-label={t('Pages')}>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Previous page')}
              disabled={pages.page === 0}
              onClick={() => setParam({ page: String(pages.page) })}
            >
              <ChevronLeft size={18} strokeWidth={1.75} />
            </button>
            <span className="small tabular">
              {t('Page {n} of {total}', { n: pages.page + 1, total: pages.pageCount })}
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Next page')}
              disabled={pages.page >= pages.pageCount - 1}
              onClick={() => setParam({ page: String(pages.page + 2) })}
            >
              <ChevronRight size={18} strokeWidth={1.75} />
            </button>
          </div>
        )}
        {ready && (
          <div className="zoom row" role="group" aria-label={t('Zoom')}>
            <button
              type="button"
              className="icon-btn zoom-step"
              aria-label={t('Zoom out')}
              onClick={() => zoom(0.8)}
            >
              <Minus size={18} strokeWidth={1.75} />
            </button>
            <span className="small tabular zoom-pct" aria-live="off">
              {zoomPct !== null ? `${zoomPct}%` : '—'}
            </span>
            <button
              type="button"
              className="icon-btn zoom-step"
              aria-label={t('Zoom in')}
              onClick={() => zoom(1.25)}
            >
              <Plus size={18} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Fit to screen')}
              onClick={fitNow}
            >
              <Maximize size={18} strokeWidth={1.75} />
            </button>
          </div>
        )}
      </header>

      {pages.clamped && a && b && (
        <div className="compare-note small" role="status">
          {t('Version {n} has {count} pages, so it shows its last page here.', {
            n: pages.clamped === 'a' ? a.number : b.number,
            count: pages.clamped === 'a' ? a.pages.length : b.pages.length,
          })}
        </div>
      )}

      <div className="viewer-body compare-body">
        {versions.length < 2 ? (
          <div className="compare-empty">
            <Alert>
              {t(
                'Compare needs at least two versions. Upload a new version to compare it with this one.',
              )}
            </Alert>
            <Link to={back} className="btn">
              {t('Back to the proof')}
            </Link>
          </div>
        ) : !ready ? (
          <div className="compare-empty">
            {notReady(a) ?? notReady(b) ?? (
              <Alert>{t('One of these versions has no preview to compare.')}</Alert>
            )}
          </div>
        ) : sideLayout ? (
          <div className="compare-side">
            <section className="compare-pane" aria-label={t('Version {n} (A)', { n: a!.number })}>
              <span className="compare-tag tag-a pane-tag" aria-hidden="true">
                {t('A · v{n}', { n: a!.number })}
              </span>
              <Surface
                label={t('Version {n}, page {p}', { n: a!.number, p: pages.a + 1 })}
                page={pageA!}
                vp={vpA}
                onVp={setVpA}
                onView={setViewA}
              >
                <Layer assets={pageA!} kind={kindOf(a)} vp={vpA} view={viewA} />
                {marks('a', vpA)}
              </Surface>
            </section>
            <section className="compare-pane" aria-label={t('Version {n} (B)', { n: b!.number })}>
              <span className="compare-tag tag-b pane-tag" aria-hidden="true">
                {t('B · v{n}', { n: b!.number })}
              </span>
              <Surface
                label={t('Version {n}, page {p}', { n: b!.number, p: pages.b + 1 })}
                page={pageB!}
                vp={vpB}
                onVp={fromB}
                onView={setViewB}
              >
                <Layer assets={pageB!} kind={kindOf(b)} vp={vpB} view={viewB} />
                {marks('b', vpB)}
              </Surface>
            </section>
          </div>
        ) : mode === 'difference' ? (
          <div className="compare-pane single">
            <Surface
              label={t('Difference between version {a} and version {b}, page {p}', {
                a: older!.number,
                b: newer!.number,
                p: pages.page + 1,
              })}
              page={pageA!}
              vp={vpA}
              onVp={setVpA}
              onView={setViewA}
            >
              <DiffLayer
                diff={diff}
                page={newerSide === 'a' ? pageA! : pageB!}
                vp={newerSide === 'a' ? vpA : vpB}
                view={viewA}
                selected={selectedRegion}
              />
            </Surface>
            <span className="compare-tag pane-tag" aria-hidden="true">
              {t('Difference · v{a} → v{b}', { a: older!.number, b: newer!.number })}
            </span>
          </div>
        ) : (
          <div className="compare-pane single" ref={swipeHost}>
            <Surface
              label={
                mode === 'overlay'
                  ? t('Version {b} over version {a} at {n}% opacity', {
                      a: a!.number,
                      b: b!.number,
                      n: opacity,
                    })
                  : t('Version {a} left of the divider, version {b} right of it', {
                      a: a!.number,
                      b: b!.number,
                    })
              }
              page={pageA!}
              vp={vpA}
              onVp={setVpA}
              onView={setViewA}
            >
              <Layer assets={pageA!} kind={kindOf(a)} vp={vpA} view={viewA} />
              <Layer
                assets={pageB!}
                kind={kindOf(b)}
                vp={vpB}
                view={viewA}
                className="compare-top"
                style={
                  mode === 'overlay'
                    ? { opacity: opacity / 100 }
                    : { clipPath: `inset(0 0 0 ${swipe * 100}%)` }
                }
              />
              {mode === 'swipe' && (
                <div
                  className="swipe-handle"
                  style={{ left: `${swipe * 100}%` }}
                  role="slider"
                  tabIndex={0}
                  aria-label={t('Divider between version {a} and version {b}', {
                    a: a!.number,
                    b: b!.number,
                  })}
                  aria-orientation="horizontal"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(swipe * 100)}
                  aria-valuetext={t('{n}% of version {a} shown', {
                    n: Math.round(swipe * 100),
                    a: a!.number,
                  })}
                  onKeyDown={(e) => {
                    const next = swipeKey(swipe, e.key, e.shiftKey);
                    if (next === null) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setSwipe(next);
                  }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    swipeDrag.current = true;
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (swipeDrag.current) swipeFromPointer(e.clientX, swipeHost.current);
                  }}
                  onPointerUp={() => (swipeDrag.current = false)}
                  onPointerCancel={() => (swipeDrag.current = false)}
                >
                  <span className="swipe-grip" aria-hidden="true" />
                </div>
              )}
            </Surface>
            <span className="compare-tag tag-a pane-tag" aria-hidden="true">
              {t('A · v{n}', { n: a!.number })}
            </span>
            <span className="compare-tag tag-b pane-tag right" aria-hidden="true">
              {t('B · v{n}', { n: b!.number })}
            </span>
          </div>
        )}
        {ready && mode === 'difference' && older && newer && (
          <DifferencePanel
            diff={diff}
            older={older}
            newer={newer}
            pageOlder={(newerSide === 'a' ? pageB : pageA)!}
            pageNewer={(newerSide === 'a' ? pageA : pageB)!}
            sensitivity={sensitivity}
            onSensitivity={setSensitivity}
            selected={selectedRegion}
            onSelect={selectRegion}
            onRetry={() => setDiffAttempt((n) => n + 1)}
          />
        )}
        {ready && mode === 'text' && older && newer && (
          <TextPanel
            tc={text}
            older={older}
            newer={newer}
            selected={selectedChange}
            onSelect={selectChange}
            onRetry={() => setTextAttempt((n) => n + 1)}
          />
        )}
      </div>
      <p id="compare-keys" className="sr-only">
        {t('Arrow keys move the image, + and − zoom, and 0 fits it to the screen.')}
      </p>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
}
