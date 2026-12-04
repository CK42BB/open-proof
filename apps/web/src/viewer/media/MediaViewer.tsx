// SPDX-License-Identifier: AGPL-3.0-only
// Video and audio proofs (PRD V-4–V-6, A-2). Video plays inside the Stage, so zoom, pan and
// the annotation layer work as on images; a shape belongs to its frame and shows only while
// that frame (or range) is on screen. Audio shows a zoomable waveform. Shortcuts: Space, J/K/L,
// , and . (frames), I/O (in/out), M (mute), [ and ] (previous / next comment).
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { CanvasBackground, Thread, Version, Viewport } from '@opensuite/proof-shared';
import { t } from '../../lib/i18n';
import { Stage, type StageController } from '../Stage';
import type { Draft, Tool } from '../tools';
import { usePlayer, type Player } from './player';
import { clockFor, spanOf } from './time';
import { Timeline } from './Timeline';
import { markIn, markOut, speedLabel, Transport, useTimeDisplay } from './Transport';
import { usePeaks, WaveformCanvas } from './Waveform';
import './media.css';

export interface MediaViewerProps {
  version: Version;
  title: string;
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
  composer: ReactNode;
  stageRef: Ref<StageController>;
  /** The viewer reads the player (seek on select, anchor on post). */
  playerRef: { current: Player | null };
  shortcutsOn: boolean;
  say: (text: string) => void;
  /** "Comment here": open the comments panel at the general composer. */
  onCommentHere: () => void;
  /** The paused position or the range changed (the comment box shows it). */
  onPosition?: () => void;
}

export function MediaViewer(props: MediaViewerProps) {
  const { version, threads } = props;
  const src =
    version.mediaAssets?.proxy && !canPlayOriginal(version)
      ? version.mediaAssets.proxy
      : version.playUrl!;
  const player = usePlayer(version, src);
  props.playerRef.current = player;
  const [display] = useTimeDisplay();
  const clock = useMemo(() => clockFor(version, display), [version, display]);
  const s = player.state;
  const main = useRef<HTMLDivElement>(null);
  const wasPlaying = useRef(false);

  // A link to a moment (?frame=1799 or ?ms=12000) opens there, paused.
  useEffect(() => {
    if (!s.ready) return;
    const q = new URLSearchParams(window.location.search);
    const f = q.get('frame');
    const ms = q.get('ms');
    if (f !== null && player.isVideo) player.seekFrame(Number(f));
    else if (ms !== null) player.seekMs(Number(ms));
  }, [s.ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tell the viewer where we stopped, so "At {time}" in the comment box is current.
  useEffect(() => {
    if (!s.playing) props.onPosition?.();
  }, [s.playing, s.frame, s.ms, s.inPoint, s.outPoint]); // eslint-disable-line react-hooks/exhaustive-deps

  // Announce where playback stopped (screen readers), PRD accessibility.
  useEffect(() => {
    if (wasPlaying.current && !s.playing)
      props.say(
        t('Paused at {time}', { time: clock.long(player.isVideo ? s.frame : Math.round(s.ms)) }),
      );
    wasPlaying.current = s.playing;
  }, [s.playing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Shortcuts.
  const kDown = useRef(false);
  useEffect(() => {
    const ordered = [...threads]
      .filter((x) => x.status === 'open' && spanOf(x, player.isVideo))
      .sort((a, b) => spanOf(a, player.isVideo)![0] - spanOf(b, player.isVideo)![0]);
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"], dialog, [role="dialog"]'))
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      const stop = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (k === ' ' && !el.closest('.stage, button, a')) {
        stop();
        return player.toggle();
      }
      if (!props.shortcutsOn) return;
      if (k === 'k' || k === 'K') {
        stop();
        kDown.current = true;
        return player.pause();
      }
      const onTrack = !!el.closest('.timeline-track');
      const stepBy = (n: number) => {
        player.step(n);
        // The focused timeline announces its own value; elsewhere, say where we are.
        if (!onTrack) {
          const pos = player.isVideo
            ? Math.max(0, Math.min(player.frameCount - 1, s.frame + n))
            : Math.max(0, Math.min(player.durationMs, Math.round(s.ms + n * 100)));
          props.say(clock.long(pos));
        }
      };
      const shuttle = (dir: -1 | 1) => {
        if (e.repeat) return;
        const speed = player.shuttle(dir);
        props.say(
          speed < 0
            ? t('Playing backwards at {rate}', { rate: speedLabel(-speed) })
            : t('Playing at {rate}', { rate: speedLabel(speed) }),
        );
      };
      if (k === 'j' || k === 'J') {
        stop();
        return kDown.current ? stepBy(-1) : shuttle(-1);
      }
      if (k === 'l' || k === 'L') {
        stop();
        return kDown.current ? stepBy(1) : shuttle(1);
      }
      if (k === ',' || k === '<') return (stop(), stepBy(e.shiftKey ? -10 : -1));
      if (k === '.' || k === '>') return (stop(), stepBy(e.shiftKey ? 10 : 1));
      if (k === 'i' || k === 'I') return (stop(), markIn(player, clock, props.say));
      if (k === 'o' || k === 'O') return (stop(), markOut(player, clock, props.say));
      if (k === 'm' || k === 'M') return (stop(), player.setMuted(!s.muted));
      if ((k === ']' || k === '[') && ordered.length) {
        stop();
        const now = player.isVideo ? s.frame : s.ms;
        const next =
          k === ']'
            ? (ordered.find((x) => spanOf(x, player.isVideo)![0] > now) ?? ordered[0]!)
            : ([...ordered].reverse().find((x) => spanOf(x, player.isVideo)![0] < now) ??
              ordered[ordered.length - 1]!);
        props.onSelect(next.id);
        props.say(
          t('Comment {n} at {time}: {text}', {
            n: next.number,
            time: clock.thread(next) ?? '',
            text: (next.comments[0]?.body ?? '').slice(0, 120),
          }),
        );
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.key === 'k' || e.key === 'K') kDown.current = false;
    };
    const onBlur = () => (kDown.current = false);
    window.addEventListener('blur', onBlur);
    // Capture: these keys mean transport here, before the viewer's J/K comment keys.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [threads, s.frame, s.ms, s.muted, props.shortcutsOn, clock]); // eslint-disable-line react-hooks/exhaustive-deps

  // Commenting pauses playback; the draft belongs to the frame on screen.
  const onDraft = (d: Draft | null) => {
    if (d) player.pause();
    props.onDraft(d);
  };

  // Shapes and pins of the frame on screen (or the instant, for variable frame rate).
  const visible = useMemo(() => {
    if (!player.isVideo) return [];
    return threads.filter((th) => {
      if (!th.at) return false;
      const sp = spanOf(th, true);
      if (!sp) return true;
      return s.frame >= sp[0] && s.frame <= sp[1];
    });
  }, [threads, s.frame, player.isVideo]);

  const commentHere = async () => {
    player.pause();
    // The comments panel is outside the full-screen player: leave full screen first.
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    props.onCommentHere();
  };

  if (!player.isVideo)
    return <AudioView {...props} player={player} clock={clock} onCommentHere={commentHere} />;

  const assets = version.pages[0]!;
  return (
    <div className="media-viewer" ref={main}>
      <div className="media-stage">
        <Stage
          ref={props.stageRef}
          assets={assets}
          kind="video"
          pdfPage={null}
          pageIndex={0}
          pageLabel={t('{title}, {time}', { title: props.title, time: clock.long(s.frame) })}
          background={props.background}
          tool={props.tool}
          color={props.color}
          canComment={props.canComment}
          threads={visible}
          selected={props.selected}
          onSelect={props.onSelect}
          draft={props.draft}
          onDraft={onDraft}
          onViewport={props.onViewport}
          composer={props.composer}
          media={player.el}
        />
      </div>
      {version.media?.vfr && (
        <p className="stage-note small" role="note">
          {t('Variable frame rate: frame numbers are approximate, so comments are kept by time.')}
        </p>
      )}
      {!s.frameAccurate && (
        <p className="stage-note small" role="note">
          {t('Frame accuracy is limited in this browser.')}
        </p>
      )}
      <Timeline
        player={player}
        version={version}
        clock={clock}
        threads={threads}
        selected={props.selected}
        onSelect={(th) => props.onSelect(th.id)}
        say={props.say}
      />
      <Transport
        player={player}
        clock={clock}
        canComment={props.canComment}
        onComment={() => void commentHere()}
        fullscreenTarget={() => main.current}
        say={props.say}
      />
    </div>
  );
}

/** The original plays here unless the browser says it can't (then a proxy, if there is one). */
function canPlayOriginal(v: Version) {
  const codec = v.media?.videoCodec;
  const el = document.createElement('video');
  if (!codec) return el.canPlayType(v.mime) !== '';
  return (
    el.canPlayType(`${v.mime}; codecs="${codec}"`) !== '' || el.canPlayType(v.mime) === 'probably'
  );
}

function AudioView(
  props: MediaViewerProps & {
    player: Player;
    clock: ReturnType<typeof clockFor>;
    onCommentHere: () => void | Promise<void>;
  },
) {
  const { player, version, clock } = props;
  const peaks = usePeaks(version.mediaAssets?.peaks ?? null);
  const total = player.durationMs;
  const [view, setView] = useState({ from: 0, to: total });
  const box = useRef<HTMLDivElement>(null);
  const s = player.state;

  const zoom = (factor: number, at = (view.from + view.to) / 2, announce = false) => {
    const span = Math.min(total, Math.max(1000, (view.to - view.from) * factor));
    let from = at - ((at - view.from) / (view.to - view.from)) * span;
    from = Math.max(0, Math.min(total - span, from));
    setView({ from, to: from + span });
    if (announce)
      props.say(t('Showing {a} to {b}', { a: clock.label(from), b: clock.label(from + span) }));
  };
  // Ctrl/⌘ + scroll zooms around the pointer.
  useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const at = view.from + ((e.clientX - r.left) / r.width) * (view.to - view.from);
      zoom(Math.exp(e.deltaY * 0.002), at);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });
  // Keep the playhead in view while playing.
  useEffect(() => {
    if (s.ms < view.from || s.ms > view.to) {
      const span = view.to - view.from;
      const from = Math.max(0, Math.min(total - span, s.ms - span * 0.1));
      setView({ from, to: from + span });
    }
  }, [s.ms]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`media-viewer audio-viewer bg-${props.background}`}>
      <div className="audio-main">
        {/* A chrome card, so text, controls and focus rings never sit on the viewer surround. */}
        <div className="audio-card">
          <h2 className="audio-title truncate">{props.title}</h2>
          <div className="audio-wave" ref={box}>
            <Timeline
              player={player}
              version={version}
              clock={clock}
              threads={props.threads}
              selected={props.selected}
              onSelect={(th) => props.onSelect(th.id)}
              view={view}
              className="timeline-audio"
              say={props.say}
            >
              <WaveformCanvas peaks={peaks} from={view.from} to={view.to} />
            </Timeline>
          </div>
          <div className="row small audio-zoom" role="group" aria-label={t('Waveform zoom')}>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Zoom out')}
              onClick={() => zoom(2, undefined, true)}
            >
              <Minus size={18} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Zoom in')}
              onClick={() => zoom(0.5, undefined, true)}
            >
              <Plus size={18} strokeWidth={1.75} />
            </button>
            {!peaks && version.mediaAssets?.peaks === null && (
              <span className="muted">
                {t('No waveform for this file. Playback and comments still work.')}
              </span>
            )}
          </div>
        </div>
      </div>
      <Transport
        player={player}
        clock={clock}
        canComment={props.canComment}
        onComment={() => void props.onCommentHere()}
        say={props.say}
      />
    </div>
  );
}
