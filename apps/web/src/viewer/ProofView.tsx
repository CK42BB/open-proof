// SPDX-License-Identifier: AGPL-3.0-only
// The review screen: artwork in the middle, tools on the left, comments on the right
// (PRD §6.5–6.6). Chrome stays neutral so the work is the hero; the canvas surround uses the
// viewer tokens only, never brand color.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  GitCompare,
  Hand,
  Highlighter,
  Info,
  Keyboard,
  Maximize,
  MessageSquare,
  MapPin,
  Minus,
  PanelRight,
  Pencil,
  Plus,
  ShieldCheck,
  Square,
  Upload,
  X,
} from 'lucide-react';
import {
  canCarryForward,
  canEditProjectContent,
  isAdmin,
  type CanvasBackground,
  type ProjectAccess,
  type Thread,
  type ThreadVisibility,
  type Viewport,
} from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { useDirectory } from '../lib/directory';
import { useGuest } from '../lib/guest';
import { relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { onEvent } from '../lib/realtime';
import { personName, useReview, useVersion } from '../lib/review';
import { toastError, useStore } from '../lib/store';
import { ACCEPT, onUploadDone, useUploads } from '../lib/uploads';
import { RenderState } from '../components/RenderState';
import { UploadTray } from '../components/UploadTray';
import { Alert, Modal, Spinner, Switch, useTitle } from '../components/ui';
import { NotFound } from '../pages/Home';
import { CarrySheet } from './CarrySheet';
import { InfoPanel } from './InfoPanel';
import type { PDFDocumentProxy, PDFPageProxy } from './pdf';
import { Stage, type StageController } from './Stage';
import { Composer, ThreadPanel, sortThreads, type Caps, type Who } from './ThreadPanel';
import { DecisionBar, DECISION_LABELS } from './DecisionBar';
import { DECISIONS, type Decision } from '@opensuite/proof-shared';
import { STATUS } from '../components/StatusChip';
import { GuestCoach } from './GuestCoach';
import { GuestIdentity } from './GuestIdentity';
import { IdentifySheet } from './IdentifySheet';
import { globalShortcutRows } from '../components/GlobalShortcuts';
import { ReviewPanel } from './ReviewPanel';
import { ensureDerived } from '../lib/media/derive';
import { MediaViewer } from './media/MediaViewer';
import { anchorOf, type Player } from './media/player';
import { clockFor } from './media/time';
import { useTimeDisplay } from './media/Transport';
import type { TimeContext } from './ThreadPanel';
import './viewer.css';
import './review.css';
import type { Draft, Tool } from './tools';

const TOOLS: Array<{ id: Tool; key: string; label: string; Icon: typeof Hand; pdfOnly?: boolean }> =
  [
    { id: 'hand', key: 'h', label: 'Pan', Icon: Hand },
    { id: 'pin', key: 'c', label: 'Comment', Icon: MapPin },
    { id: 'rect', key: 'r', label: 'Rectangle', Icon: Square },
    { id: 'ellipse', key: 'e', label: 'Ellipse', Icon: Circle },
    { id: 'arrow', key: 'a', label: 'Arrow', Icon: ArrowUpRight },
    { id: 'draw', key: 'd', label: 'Draw', Icon: Pencil },
    { id: 'highlight', key: 't', label: 'Highlight text', Icon: Highlighter, pdfOnly: true },
  ];

const BACKGROUNDS: Array<{ id: CanvasBackground; label: string }> = [
  { id: 'neutral-gray', label: 'Neutral gray' },
  { id: 'dark-gray', label: 'Dark gray' },
  { id: 'black', label: 'Black' },
  { id: 'white', label: 'White' },
  { id: 'checker', label: 'Checkerboard' },
];

const BG_KEY = 'oproof.viewer.background';
const KEYS_KEY = 'oproof.viewer.singleKeyShortcuts';

/** Move keyboard focus once React has rendered (new pin, stage after cancel). */
const focusSoon = (selector: string) =>
  requestAnimationFrame(() => (document.querySelector(selector) as HTMLElement | null)?.focus());

/** `?decide=approved` (the Chat `/proof approve` link) offers that decision first. */
const decideParam = (v: string | null) =>
  v && (DECISIONS as readonly string[]).includes(v) ? (v as Decision) : null;

export function ProofView() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const me = useStore((s) => s.me);
  const guest = useGuest((s) => s.me);
  const settings = useStore((s) => s.settings);
  const users = useDirectory((s) => s.users);
  const { proof, versions, threads, loading, error, selected, review, people } = useReview();
  const viewer: Who = useMemo(
    () => (me ? { type: 'user', id: me.id } : { type: 'guest', id: guest?.id ?? '' }),
    [me, guest?.id],
  );
  const nameFor = useCallback(
    (type: string, pid: string | null) => personName(people, users, type, pid, t('Someone')),
    [people, users],
  );
  const [identify, setIdentify] = useState<{
    reason: 'comment' | 'decide';
    then?: () => void;
    /** Closing the sheet cancels the pending comment (the composer stays open, not stuck). */
    cancel?: () => void;
  } | null>(null);
  const version = useVersion();
  const detail = useProjects((s) => (proof ? s.details[proof.projectId] : undefined));
  const stage = useRef<StageController>(null);
  const [tool, setTool] = useState<Tool>('pin');
  const [color, setColor] = useState(1);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [vp, setVp] = useState<Viewport | null>(null);
  const [panel, setPanel] = useState<'comments' | 'review' | 'info' | null>(() =>
    params.get('panel') === 'review'
      ? 'review'
      : window.matchMedia('(max-width: 760px)').matches
        ? null
        : 'comments',
  );
  const [focus, setFocus] = useState(false);
  const [help, setHelp] = useState(false);
  const [background, setBackground] = useState<CanvasBackground>(
    () =>
      (localStorage.getItem(BG_KEY) as CanvasBackground | null) ??
      settings?.defaultCanvas ??
      'neutral-gray',
  );
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfPage, setPdfPage] = useState<PDFPageProxy | null>(null);
  const announcement = useReview((s) => s.announcement);
  const say = useReview((s) => s.say);
  const [shortcutsOn, setShortcutsOn] = useState(() => localStorage.getItem(KEYS_KEY) !== 'off');
  const [carryFor, setCarryFor] = useState<string | null>(null);
  const awaitingCarry = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useTitle(proof?.name ?? t('Proof'));

  const [page, setPage] = useState(() => Math.max(0, Number(params.get('page') ?? 1) - 1));

  // Load the proof (and the project, for permissions).
  useEffect(() => {
    const n = Number(params.get('v')) || undefined;
    void useReview.getState().open(id, n);
    return () => useReview.getState().close();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (proof && !detail && me)
      void useProjects
        .getState()
        .loadProject(proof.projectId)
        .catch(() => {});
  }, [proof, detail, me]);

  // Keep the URL in step with the version, page and selected thread (one update, no races).
  useEffect(() => {
    if (!version) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('v', String(version.number));
        if (version.viewer === 'pdf') next.set('page', String(page + 1));
        else next.delete('page');
        if (selected) next.set('thread', selected);
        else next.delete('thread');
        return next;
      },
      { replace: true },
    );
  }, [version?.number, page, selected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const want = params.get('thread');
    if (want && threads[want] && !selected) useReview.getState().select(want);
  }, [threads]); // eslint-disable-line react-hooks/exhaustive-deps

  const access: ProjectAccess = detail
    ? { memberRole: detail.project.myRole, archived: detail.project.status === 'archived' }
    : { memberRole: null, archived: true };
  const caps: Caps = {
    canComment: !!review?.me.canComment,
    canCommentInternal: !!review?.me.canCommentInternal,
    canTriage: !!review?.me.canTriage,
    orgAdmin: !!me && isAdmin(me),
  };
  // Share-link visitors may comment once they say who they are: show the tools, ask on post.
  const needsIdentity =
    !me && !caps.canComment && !!guest?.shareLink?.canComment && !proof?.lockedAt;
  const canComment = caps.canComment || needsIdentity;
  const canUpload = !!me && canEditProjectContent(me, access) && !proof?.lockedAt;
  const isCurrent = !!version && version.id === proof?.currentVersion?.id;
  const blocker = review?.me.blocker ?? null;
  // Shown to people who can decide now, and (after deciding) to show what they decided and
  // what happens next, even once their decision completed the review.
  const showDecisionBar =
    !!review &&
    isCurrent &&
    (blocker === null ||
      blocker === 'not_verified' ||
      blocker === 'verify_again' ||
      !!review.me.decision);
  const isPdf = version?.viewer === 'pdf';
  const isMedia = version?.viewer === 'video' || version?.viewer === 'audio';
  const isAudio = version?.viewer === 'audio';
  const playerRef = useRef<Player | null>(null);
  // Re-render when the paused position changes, so "At {time}" in the comment box is current.
  const [, setMediaTick] = useState(0);
  const draftAnchor = useRef<ReturnType<typeof anchorOf> | null>(null);
  const [display] = useTimeDisplay();
  const clock = useMemo(
    () => (version && isMedia ? clockFor(version, display) : null),
    [version, isMedia, display],
  );
  const time: TimeContext | undefined = clock
    ? {
        label: clock.thread,
        anchor: () => {
          const p = playerRef.current;
          const a = p ? anchorOf(p) : { ms: { start: 0, end: 0 } };
          const pos = a.frames ?? a.ms!;
          return {
            ...a,
            label:
              pos.end > pos.start
                ? t('{a} to {b}', { a: clock.label(pos.start), b: clock.label(pos.end) })
                : clock.label(pos.start),
          };
        },
      }
    : undefined;
  // Video and audio wait for a browser to prepare previews (ADR 0008): teammates do it.
  useEffect(() => {
    if (me && version) ensureDerived(version);
  }, [me, version?.id, version?.renderStatus]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = version?.renderStatus === 'ready';
  const pageCount = version?.pages.length ?? 0;
  const assets = version?.pages[Math.min(page, Math.max(0, pageCount - 1))];

  // pdf.js document for vector rendering.
  useEffect(() => {
    if (!isPdf || !ready || !version) return;
    let task: { destroy(): Promise<void> } | null = null;
    let cancelled = false;
    void import('./pdf').then(({ openPdf }) => {
      if (cancelled) return;
      const t2 = openPdf(version.sourceUrl);
      task = t2;
      t2.promise.then((doc) => !cancelled && setPdf(doc)).catch(() => {});
    });
    return () => {
      cancelled = true;
      setPdf(null);
      setPdfPage(null);
      void task?.destroy();
    };
  }, [isPdf, ready, version?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    setPdfPage(null);
    pdf
      .getPage(Math.min(page, pdf.numPages - 1) + 1)
      .then((p) => !cancelled && setPdfPage(p))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdf, page]);

  const allThreads = useMemo(() => Object.values(threads), [threads]);
  const pageThreads = useMemo(
    () =>
      sortThreads(
        allThreads.filter((x) => x.page === page && x.at),
        'position',
      ),
    [allThreads, page],
  );
  const openCount = allThreads.filter((x) => x.status === 'open').length;

  const selectThread = useCallback(
    (th: Thread | string | null) => {
      const tt = typeof th === 'string' ? threads[th] : th;
      useReview.getState().select(tt?.id ?? null);
      if (tt && tt.at && tt.page !== page) setPage(tt.page);
      // Timed comments: jump to their moment, paused.
      const p = playerRef.current;
      if (tt && p) {
        p.pause();
        if (p.isVideo && tt.frames) p.seekFrame(tt.frames.start);
        else if (tt.ms) p.seekMs(tt.ms.start);
      }
      if (tt && !panel) setPanel('comments');
    },
    [threads, page, setPage, panel],
  );

  // New comments from others: announce them politely (screen readers).
  useEffect(
    () =>
      onEvent((ev) => {
        if (
          ev.type === 'thread.created' &&
          ev.data.thread.versionId === useReview.getState().versionId
        ) {
          const th = ev.data.thread;
          if ((th.authorType !== viewer.type || th.authorId !== viewer.id) && !th.carriedFromId)
            say(
              clock && clock.thread(th)
                ? t('New comment {n} from {name} at {time}', {
                    n: th.number,
                    name: nameFor(th.authorType, th.authorId),
                    time: clock.thread(th)!,
                  })
                : t('New comment {n} from {name} on page {page}', {
                    n: th.number,
                    name: nameFor(th.authorType, th.authorId),
                    page: th.page + 1,
                  }),
            );
        }
        if (
          ev.type === 'comment.created' &&
          (ev.data.comment.authorType !== viewer.type || ev.data.comment.authorId !== viewer.id) &&
          ev.data.proofId === id
        )
          say(
            t('New reply from {name}', {
              name: nameFor(ev.data.comment.authorType, ev.data.comment.authorId),
            }),
          );
        if (
          ev.type === 'decision.created' &&
          ev.data.decision.proofId === id &&
          (ev.data.decision.principalType !== viewer.type ||
            ev.data.decision.principalId !== viewer.id)
        )
          say(
            t('{name}: {decision} on v{n}', {
              name: ev.data.decision.name,
              decision: DECISION_LABELS[ev.data.decision.decision](),
              n: ev.data.decision.versionNumber,
            }),
          );
        if (ev.type === 'review.updated' && ev.data.review.proofId === id) {
          const before = useReview.getState().review?.status;
          if (before && before !== ev.data.review.status)
            say(t('The proof is now: {status}', { status: STATUS[ev.data.review.status].label() }));
        }
      }),
    [id, viewer, nameFor, say, clock],
  );

  // A new version I uploaded: switch to it, then offer carry-forward once it's ready.
  useEffect(
    () =>
      onUploadDone((item) => {
        if (item.result?.proofId === id && item.result.versionId) {
          awaitingCarry.current = item.result.versionId;
          void useReview.getState().reload();
        }
      }),
    [id],
  );
  useEffect(() => {
    const want = awaitingCarry.current;
    if (!want) return;
    const v = versions.find((x) => x.id === want);
    if (!v) return;
    if (useReview.getState().versionId !== want) void useReview.getState().selectVersion(want);
    if (v.renderStatus === 'ready') {
      awaitingCarry.current = null;
      api
        .get<{ items: unknown[] }>(`/versions/${want}/carry-forward`)
        .then((r) => r.items.length && setCarryFor(want))
        .catch(() => {});
    }
  }, [versions]);

  // On narrow screens the comments sheet makes way for the composer.
  useEffect(() => {
    if (draft && window.matchMedia('(max-width: 760px)').matches) setPanel(null);
  }, [draft]);

  const post = async (body: string, visibility: ThreadVisibility): Promise<void> => {
    if (!draft || !version) return;
    if (needsIdentity)
      return new Promise<void>((resolve, reject) =>
        setIdentify({
          reason: 'comment',
          cancel: () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })),
          then: () => {
            void useReview
              .getState()
              .loadReview()
              .then(() =>
                api.post<Thread>(`/versions/${version.id}/threads`, {
                  page: draft.page,
                  at: draft.at,
                  shape: draft.shape,
                  ...draftAnchor.current,
                  color,
                  visibility: 'everyone',
                  body,
                }),
              )
              .then((th) => {
                useReview.getState().upsertThread(th);
                useReview.getState().select(th.id);
                setDraft(null);
                say(t('Comment {n} posted', { n: th.number }));
                resolve();
              }, reject);
          },
        }),
      );
    const th = await api.post<Thread>(`/versions/${version.id}/threads`, {
      page: draft.page,
      at: draft.at,
      shape: draft.shape,
      ...draftAnchor.current,
      color,
      visibility,
      body,
    });
    useReview.getState().upsertThread(th);
    useReview.getState().select(th.id);
    setDraft(null);
    say(t('Comment {n} posted', { n: th.number }));
    focusSoon(th.at ? `.pin[data-id="${th.id}"]` : `#thread-${th.id} .thread-head`);
  };
  const cancelDraft = () => {
    setDraft(null);
    focusSoon('.stage');
  };

  // Keyboard shortcuts (listed in the ? overlay).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const inPanel = !!el.closest('.thread-panel');
      const ordered = sortThreads(
        allThreads.filter((x) => x.status === 'open'),
        'position',
      );
      const idx = ordered.findIndex((x) => x.id === selected);
      if (e.key === '?') return setHelp(true);
      if (e.key === 'Escape') {
        if (draft) return cancelDraft();
        if (focus) return setFocus(false);
        if (selected) return useReview.getState().select(null);
      }
      if (e.key === 'PageDown' || (e.key === 'ArrowRight' && e.shiftKey && !el.closest('.stage')))
        return page < pageCount - 1 && (e.preventDefault(), setPage(page + 1));
      if (e.key === 'PageUp') return page > 0 && (e.preventDefault(), setPage(page - 1));
      // Single-key shortcuts can be turned off in the ? overlay (WCAG 2.1.4).
      if (!shortcutsOn) return;
      const step = (to: Thread) => {
        selectThread(to);
        say(
          t('Comment {n} of {total}: {text}', {
            n: to.number,
            total: ordered.length,
            text: (to.comments[0]?.body ?? '').slice(0, 120),
          }),
        );
      };
      if (e.key === 'j' && ordered.length) return step(ordered[(idx + 1) % ordered.length]!);
      if (e.key === 'k' && ordered.length)
        return step(ordered[(idx - 1 + ordered.length) % ordered.length]!);
      if (e.key === 'f') return setFocus((x) => !x);
      if (inPanel && e.key === 'r') return; // the comments panel handles R (resolve / reopen)
      if (isAudio) return;
      const tl = TOOLS.find((x) => x.key === e.key && (!x.pdfOnly || isPdf));
      if (tl && (canComment || tl.id === 'hand')) setTool(tl.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    allThreads,
    selected,
    draft,
    focus,
    page,
    pageCount,
    setPage,
    selectThread,
    canComment,
    isPdf,
    isAudio,
    shortcutsOn,
    say,
  ]);

  if (error instanceof ApiError && error.status === 404) return <NotFound />;
  if (error)
    return (
      <div className="page">
        <Alert kind="error">
          {errorMessage(error)}{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => void useReview.getState().reload()}
          >
            {t('Try again')}
          </button>
        </Alert>
      </div>
    );
  if (!proof || loading)
    return (
      <div className="boot">
        <Spinner label={t('Opening proof…')} />
      </div>
    );

  const zoomPct = vp && version ? Math.round((vp.zoom / (isPdf ? 96 / 72 : 1)) * 100) : null;
  const visibleTools = TOOLS.filter((x) => !x.pdfOnly || isPdf).filter(
    (x) => x.id === 'hand' || canComment,
  );

  return (
    <div className={`viewer${focus ? ' focus' : ''}${panel ? ' with-panel' : ''}`}>
      <header className="viewer-bar">
        {me ? (
          <Link
            to={`/projects/${proof.projectId}${proof.folderId ? `?folder=${proof.folderId}` : ''}`}
            className="icon-btn"
            aria-label={t('Back to the project')}
          >
            <ArrowLeft size={20} strokeWidth={1.75} />
          </Link>
        ) : (
          (guest?.proofIds.length ?? 0) > 1 && (
            <Link to="/" className="icon-btn" aria-label={t('All proofs shared with you')}>
              <ArrowLeft size={20} strokeWidth={1.75} />
            </Link>
          )
        )}
        <h1 className="viewer-title truncate" title={proof.name}>
          {proof.name}
        </h1>
        {versions.length > 0 && (
          <select
            className="version-select"
            aria-label={t('Version')}
            value={version?.id ?? ''}
            onChange={(e) => {
              setDraft(null);
              void useReview.getState().selectVersion(e.target.value);
            }}
          >
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {me
                  ? t('v{n} · {name} · {when}', {
                      n: v.number,
                      name: nameFor('user', v.uploadedBy),
                      when: relativeTime(v.createdAt),
                    })
                  : t('v{n} · {when}', { n: v.number, when: relativeTime(v.createdAt) })}
                {v.id === proof.currentVersion?.id ? ` (${t('current')})` : ''}
              </option>
            ))}
          </select>
        )}
        <span className="grow" />
        {!me && <GuestIdentity proofId={proof.id} className="wide-only" />}
        {versions.length > 1 && (
          <Link
            className="btn btn-sm"
            to={`/proofs/${proof.id}/compare?a=${versions[1]!.id}&b=${versions[0]!.id}`}
          >
            <GitCompare size={16} strokeWidth={1.75} aria-hidden="true" />{' '}
            <span className="hide-narrow">{t('Compare')}</span>
          </Link>
        )}
        {isPdf && pageCount > 1 && (
          <div className="pager row" role="group" aria-label={t('Pages')}>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Previous page')}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={18} strokeWidth={1.75} />
            </button>
            <label className="row small">
              <span className="sr-only">{t('Page number')}</span>
              <input
                className="page-input tabular"
                type="number"
                min={1}
                max={pageCount}
                value={page + 1}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (n >= 1 && n <= pageCount) setPage(n - 1);
                }}
              />
              <span className="muted">{t('of {n}', { n: pageCount })}</span>
            </label>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Next page')}
              disabled={page >= pageCount - 1}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={18} strokeWidth={1.75} />
            </button>
          </div>
        )}
        {ready && !isAudio && (
          <div className="zoom row" role="group" aria-label={t('Zoom')}>
            <button
              type="button"
              className="icon-btn zoom-step"
              aria-label={t('Zoom out')}
              onClick={() => stage.current?.zoomBy(0.8)}
            >
              <Minus size={18} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="btn btn-sm tabular zoom-pct"
              onClick={() => stage.current?.actualSize()}
              title={t('Actual size (1)')}
            >
              {zoomPct !== null ? `${zoomPct}%` : '—'}
            </button>
            <button
              type="button"
              className="icon-btn zoom-step"
              aria-label={t('Zoom in')}
              onClick={() => stage.current?.zoomBy(1.25)}
            >
              <Plus size={18} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Fit to screen (0)')}
              onClick={() => stage.current?.fit()}
            >
              <Maximize size={18} strokeWidth={1.75} />
            </button>
          </div>
        )}
        <select
          className="bg-select"
          aria-label={t('Background')}
          value={background}
          onChange={(e) => {
            setBackground(e.target.value as CanvasBackground);
            localStorage.setItem(BG_KEY, e.target.value);
          }}
        >
          {BACKGROUNDS.map((b) => (
            <option key={b.id} value={b.id}>
              {t(b.label)}
            </option>
          ))}
        </select>
        {canUpload && (
          <>
            <button type="button" className="btn btn-sm" onClick={() => fileInput.current?.click()}>
              <Upload size={16} strokeWidth={1.75} aria-hidden="true" />{' '}
              <span className="hide-narrow">{t('New version')}</span>
            </button>
            <input
              ref={fileInput}
              type="file"
              accept={ACCEPT}
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) useUploads.getState().add([f], { proofId: proof.id });
                e.target.value = '';
              }}
            />
          </>
        )}
        {version && review?.me.canDownload && (
          <a
            className="icon-btn"
            href={version.sourceUrl}
            download
            aria-label={t('Download the original')}
            title={t('Download the original')}
          >
            <Download size={18} strokeWidth={1.75} />
          </a>
        )}
        <button
          type="button"
          className="icon-btn shortcuts-btn"
          aria-label={t('Keyboard shortcuts (?)')}
          onClick={() => setHelp(true)}
        >
          <Keyboard size={18} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-pressed={panel === 'info'}
          aria-label={t('File information')}
          onClick={() => setPanel(panel === 'info' ? null : 'info')}
        >
          <Info size={18} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={panel === 'review'}
          onClick={() => setPanel(panel === 'review' ? null : 'review')}
        >
          <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="hide-narrow">{t('Review')}</span>
        </button>
        <button
          type="button"
          className="btn btn-sm comments-toggle"
          aria-pressed={panel === 'comments'}
          onClick={() => setPanel(panel === 'comments' ? null : 'comments')}
        >
          <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>{plural(openCount, '{n} open', '{n} open')}</span>
          <PanelRight size={16} strokeWidth={1.75} aria-hidden="true" className="hide-narrow" />
        </button>
      </header>

      <div className="viewer-body">
        {ready && !isAudio && (
          <div
            className="toolbar"
            role="toolbar"
            aria-label={t('Annotation tools')}
            aria-orientation="vertical"
          >
            {visibleTools.map(({ id: tid, key, label, Icon }) => (
              <button
                key={tid}
                type="button"
                className={tool === tid ? 'tool active' : 'tool'}
                aria-pressed={tool === tid}
                aria-label={t('{tool} ({key})', { tool: t(label), key: key.toUpperCase() })}
                title={t('{tool} ({key})', { tool: t(label), key: key.toUpperCase() })}
                onClick={() => setTool(tid)}
              >
                <Icon size={20} strokeWidth={1.75} />
              </button>
            ))}
            {canComment && <span className={`tool-color c-${color}`} aria-hidden="true" />}
          </div>
        )}
        {isPdf && ready && pageCount > 1 && (
          <nav className="page-strip" aria-label={t('Pages')}>
            <ol>
              {version!.pages.map((p, i) => {
                const n = allThreads.filter(
                  (x) => x.page === i && x.status === 'open' && x.at,
                ).length;
                return (
                  <li key={i}>
                    <button
                      type="button"
                      className={i === page ? 'active' : ''}
                      aria-current={i === page ? 'page' : undefined}
                      onClick={() => setPage(i)}
                    >
                      {p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : null}
                      <span className="small">
                        {t('Page {n}', { n: i + 1 })}
                        {n > 0 && (
                          <span className="count-badge">
                            {plural(n, '{n} comment', '{n} comments')}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        )}
        <div className="viewer-main">
          {!version && <Alert>{t('This proof has no versions yet.')}</Alert>}
          {version && !ready && (
            <div className={`stage-placeholder bg-${background}`}>
              <div className="card stack">
                <RenderState version={version} detailed />
                {version.renderStatus === 'failed' && canUpload && (
                  <div className="row">
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        api
                          .post(`/versions/${version.id}/render`)
                          .then(() => useReview.getState().reload())
                          .catch(toastError)
                      }
                    >
                      {t('Try again')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => fileInput.current?.click()}
                    >
                      {t('Upload a new version')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
          {version && ready && isMedia && version.media && (
            <MediaViewer
              version={version}
              title={proof.name}
              background={background}
              tool={tool}
              color={color}
              canComment={canComment}
              threads={allThreads}
              selected={selected}
              onSelect={(tid) => selectThread(tid)}
              draft={draft}
              onDraft={(d) => {
                draftAnchor.current = d && playerRef.current ? anchorOf(playerRef.current) : null;
                setDraft(d);
              }}
              onViewport={setVp}
              stageRef={stage}
              playerRef={playerRef}
              shortcutsOn={shortcutsOn}
              say={say}
              onPosition={() => setMediaTick((n) => n + 1)}
              onCommentHere={() => {
                setPanel('comments');
                focusSoon('#general-comment');
              }}
              composer={
                draft ? (
                  <Composer
                    color={color}
                    onColor={setColor}
                    onPost={post}
                    onCancel={cancelDraft}
                    allowInternal={caps.canCommentInternal}
                  />
                ) : null
              }
            />
          )}
          {version && ready && !isMedia && assets && (
            <Stage
              ref={stage}
              assets={assets}
              kind={isPdf ? 'pdf' : 'image'}
              pdfPage={pdfPage}
              pageIndex={page}
              pageLabel={
                isPdf ? t('Page {n} of {total}', { n: page + 1, total: pageCount }) : proof.name
              }
              background={background}
              tool={tool}
              color={color}
              canComment={canComment}
              threads={pageThreads}
              selected={selected}
              onSelect={(tid) => selectThread(tid)}
              draft={draft}
              onDraft={setDraft}
              onViewport={setVp}
              composer={
                draft ? (
                  <Composer
                    color={color}
                    onColor={setColor}
                    onPost={post}
                    onCancel={cancelDraft}
                    allowInternal={caps.canCommentInternal}
                  />
                ) : null
              }
            />
          )}
          {version && version.renderWarnings.length > 0 && ready && (
            <div className="stage-note small" role="status">
              {version.renderWarnings
                .map((w) =>
                  w.code === 'too_many_pages'
                    ? t('Only the first {max} pages were prepared for review.', {
                        max: String(w.detail.max),
                      })
                    : '',
                )
                .join(' ')}
            </div>
          )}
        </div>
        {panel && version && (
          <aside
            className="viewer-panel"
            aria-label={
              panel === 'info'
                ? t('File information')
                : panel === 'review'
                  ? t('Review')
                  : t('Comments')
            }
          >
            <button
              type="button"
              className="icon-btn panel-close"
              aria-label={t('Close panel')}
              onClick={() => setPanel(null)}
            >
              <X size={18} strokeWidth={1.75} />
            </button>
            {panel === 'comments' ? (
              <ThreadPanel
                threads={allThreads}
                selected={selected}
                onSelect={selectThread}
                viewer={viewer}
                nameFor={nameFor}
                caps={caps}
                canComment={caps.canComment}
                isPdf={isPdf}
                page={page}
                versionId={version.id}
                time={ready ? time : undefined}
              />
            ) : panel === 'review' ? (
              <ReviewPanel internal={!!me} />
            ) : (
              <InfoPanel version={version} page={page} users={users} />
            )}
          </aside>
        )}
      </div>

      {showDecisionBar && review && version && (
        <DecisionBar
          review={review}
          version={version}
          meKey={`${viewer.type}:${viewer.id}`}
          onNeedsVerification={() => setIdentify({ reason: 'decide' })}
          onReviewOpen={() => setPanel('comments')}
          suggested={decideParam(params.get('decide'))}
        />
      )}
      {identify && (
        <IdentifySheet
          reason={identify.reason}
          onClose={() => {
            identify.cancel?.();
            setIdentify(null);
          }}
          onDone={() => {
            const then = identify.then;
            setIdentify(null);
            void useReview.getState().loadReview();
            void useReview
              .getState()
              .loadPeople()
              .catch(() => {});
            then?.();
          }}
        />
      )}
      {!me && guest && guest.identified && !guest.coached && ready && (
        <GuestCoach onDone={() => void useGuest.getState().markCoached()} />
      )}
      <LiveRegion announcement={announcement} />
      {help && (
        <ShortcutsModal
          onClose={() => setHelp(false)}
          isPdf={isPdf}
          media={isMedia ? (isAudio ? 'audio' : 'video') : null}
          enabled={shortcutsOn}
          onToggle={(on) => {
            setShortcutsOn(on);
            localStorage.setItem(KEYS_KEY, on ? 'on' : 'off');
          }}
        />
      )}
      {carryFor &&
        me &&
        version &&
        canCarryForward(me, { uploadedBy: version.uploadedBy }, access) && (
          <CarrySheet versionId={carryFor} users={users} onClose={() => setCarryFor(null)} />
        )}
      <UploadTray />
    </div>
  );
}

function ShortcutsModal({
  onClose,
  isPdf,
  media,
  enabled,
  onToggle,
}: {
  onClose: () => void;
  isPdf: boolean;
  media: 'video' | 'audio' | null;
  enabled: boolean;
  onToggle: (on: boolean) => void;
}) {
  type Row = [string, string];
  const video = media === 'video';
  const mediaRows: Row[] = media
    ? [
        [t('Space'), t('Play or pause (works even with single-key shortcuts off)')],
        ['J / K / L', t('Play backwards / pause / play (press again to go faster)')],
        [
          t('K + J / K + L'),
          video ? t('Step one frame back / forward') : t('Step 0.1 s back / forward'),
        ],
        [
          ', / .',
          video
            ? t('Previous / next frame (Shift: 10 frames)')
            : t('Back / forward 0.1 s (Shift: 1 s)'),
        ],
        ['I / O', t('Mark in / out (a range to loop or comment on)')],
        ['M', t('Mute or unmute')],
        ['[ / ]', t('Previous / next comment in time')],
        [
          t('On the timeline'),
          video
            ? t(
                'Arrow keys move by a frame (Shift: 10), Page Up / Page Down by a second, Home and End jump to the ends',
              )
            : t(
                'Arrow keys move by 0.1 s (Shift: 1 s), Page Up / Page Down by 5 s, Home and End jump to the ends',
              ),
        ],
      ]
    : [];
  const artworkRows: Row[] =
    media === 'audio'
      ? []
      : [
          ['H', t('Pan tool')],
          ['C', t('Comment (pin) tool')],
          ['R', t('Rectangle tool (in the comments list: resolve or reopen)')],
          ['E', t('Ellipse tool')],
          ['A', t('Arrow tool')],
          ['D', t('Draw tool')],
          ...(isPdf ? ([['T', t('Highlight text tool')]] as Row[]) : []),
          [t('Enter'), t('On the artwork: place a comment with the keyboard')],
          [t('Arrow keys'), t('Pan, or move the crosshair (Shift: faster)')],
          [t('Space + drag'), t('Pan with any tool')],
          ['0', t('Fit to screen')],
          ['1', t('Actual size')],
          ['+ / −', t('Zoom in / out')],
          [t('Ctrl/⌘ + scroll'), t('Zoom around the pointer')],
        ];
  const rows: Row[] = [
    ['?', t('Show this list')],
    ...globalShortcutRows(),
    ...mediaRows,
    ...artworkRows,
    ...(media === 'audio' ? ([[t('Ctrl/⌘ + scroll'), t('Zoom the waveform')]] as Row[]) : []),
    ...(isPdf ? ([[t('Page Up / Page Down'), t('Previous / next page')]] as Row[]) : []),
    ...(media ? [] : ([['J / K', t('Next / previous open comment')]] as Row[])),
    ['F', t('Focus mode: hide everything but the artwork')],
    [t('Esc'), t('Cancel a comment, leave focus mode, clear the selection')],
    [t('Ctrl/⌘ + Enter'), t('Post a comment or reply')],
  ];
  return (
    <Modal title={t('Keyboard shortcuts')} onClose={onClose}>
      <Switch
        label={t('Single-key shortcuts')}
        hint={t(
          'Letter keys pick tools and move between comments. Turn this off if you use speech input or they get in your way.',
        )}
        checked={enabled}
        onChange={onToggle}
      />
      <p className="small muted">
        {t(
          'Highlight text needs a pointer to select text; with the keyboard, place a comment pin instead.',
        )}
      </p>
      <table className="table shortcuts">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k + v}>
              <td>
                <kbd>{k}</kbd>
              </td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

/**
 * One persistent polite region. Each announcement clears it, then sets the text on the next
 * frame, so screen readers read repeats and regions are never inserted already filled.
 */
function LiveRegion({ announcement }: { announcement: { text: string; n: number } }) {
  const [text, setText] = useState('');
  useEffect(() => {
    setText('');
    const f = requestAnimationFrame(() => setText(announcement.text));
    return () => cancelAnimationFrame(f);
  }, [announcement]);
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  );
}
