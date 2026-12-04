// SPDX-License-Identifier: AGPL-3.0-only
// The timeline under a video (PRD V-4, V-6, A-2): a frame-accurate playhead, comment markers
// (dots for a moment, bars for a range; dashed for internal), the in/out range, scrub
// thumbnails on hover, click to seek and drag to mark a range. It's a slider for assistive
// technology; the comments list is the equivalent for the markers.
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import type { SpriteSheet, Thread, Version } from '@opensuite/proof-shared';
import { t } from '../../lib/i18n';
import type { Player } from './player';
import { spanOf, type Clock } from './time';

interface Props {
  player: Player;
  version: Version;
  clock: Clock;
  threads: Thread[];
  selected: string | null;
  onSelect: (th: Thread) => void;
  /** Optional slot drawn under the markers (the audio waveform). */
  children?: React.ReactNode;
  /** Visible window for a zoomed timeline (audio), in the player's units. */
  view?: { from: number; to: number };
  className?: string;
  say: (text: string) => void;
}

function spriteFor(version: Version, ms: number) {
  const a = version.mediaAssets;
  if (!a?.sprites.length || !a.spriteIntervalMs) return null;
  const total = a.sprites.reduce((n, s) => n + s.count, 0);
  const i = Math.max(0, Math.min(total - 1, Math.floor(ms / a.spriteIntervalMs)));
  const sheet = a.sprites.find((s) => i >= s.first && i < s.first + s.count) as SpriteSheet;
  const j = i - sheet.first;
  return { sheet, x: (j % sheet.cols) * sheet.tileW, y: Math.floor(j / sheet.cols) * sheet.tileH };
}

export function Timeline({
  player,
  version,
  clock,
  threads,
  selected,
  onSelect,
  children,
  view,
  className,
  say,
}: Props) {
  const track = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ pos: number; x: number } | null>(null);
  const drag = useRef<{ start: number; moved: boolean } | null>(null);
  const s = player.state;
  const isVideo = player.isVideo;
  const max = isVideo ? player.frameCount - 1 : player.durationMs;
  const from = view?.from ?? 0;
  const to = view?.to ?? max;
  const span = Math.max(1, to - from);
  const now = isVideo ? s.frame : s.ms;
  // While playing, the slider keeps its last paused value: screen readers would otherwise read
  // every frame. "Paused at …" is announced when playback stops.
  const spoken = useRef(now);
  if (!s.playing) spoken.current = now;
  const pct = (pos: number) => ((pos - from) / span) * 100;
  const toMs = (pos: number) => (isVideo ? (pos * player.fpsDen * 1000) / player.fpsNum : pos);

  const posAt = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const p = from + f * span;
    return isVideo ? Math.round(p) : Math.round(p);
  };
  const seek = (pos: number) => (isVideo ? player.seekFrame(pos) : player.seekMs(pos));

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const p = posAt(e.clientX);
    drag.current = { start: p, moved: false };
    player.pause();
    seek(p);
  };
  const onMove = (e: PointerEvent) => {
    const p = posAt(e.clientX);
    const r = track.current!.getBoundingClientRect();
    // Keep the thumbnail inside the track (no sideways scroll at 360 px).
    const half = Math.min(r.width / 2, 90);
    setHover({ pos: p, x: Math.max(half, Math.min(r.width - half, e.clientX - r.left)) });
    const d = drag.current;
    if (!d) return;
    if (Math.abs(p - d.start) > (isVideo ? 1 : span / 400)) d.moved = true;
    if (d.moved) {
      player.setRange(d.start, p);
      seek(p);
    }
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved && s.inPoint !== null && s.outPoint !== null)
      say(t('Range {a} to {b}', { a: clock.long(s.inPoint), b: clock.long(s.outPoint) }));
  };

  const onKey = (e: KeyboardEvent) => {
    const big = e.shiftKey;
    const stepUnit = isVideo ? (big ? 10 : 1) : big ? 1000 : 100;
    const page = isVideo ? Math.round(player.fpsNum / player.fpsDen) : 5000;
    const map: Record<string, () => void> = {
      ArrowLeft: () => player.step(isVideo ? -stepUnit : -stepUnit / 100),
      ArrowRight: () => player.step(isVideo ? stepUnit : stepUnit / 100),
      PageDown: () => seek(Math.max(0, player.position() - page)),
      PageUp: () => seek(Math.min(max, player.position() + page)),
      Home: () => seek(0),
      End: () => seek(max),
    };
    const f = map[e.key];
    if (f && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      f();
    }
  };

  const sprite = hover && isVideo ? spriteFor(version, toMs(hover.pos)) : null;
  const marks = threads
    .map((th) => ({ th, span: spanOf(th, isVideo) }))
    .filter((m): m is { th: Thread; span: [number, number] } => !!m.span)
    .filter((m) => m.span[1] >= from && m.span[0] <= to);
  const hasRange = s.inPoint !== null && s.outPoint !== null;

  return (
    <div className={`timeline ${className ?? ''}`}>
      <div
        ref={track}
        className="timeline-track"
        role="slider"
        tabIndex={0}
        aria-label={isVideo ? t('Timeline') : t('Waveform')}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.round(spoken.current)}
        aria-valuetext={clock.long(Math.round(spoken.current))}
        aria-orientation="horizontal"
        onKeyDown={onKey}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={() => setHover(null)}
      >
        {children}
        {hasRange && (
          <span
            className="timeline-range"
            style={
              {
                left: `${pct(s.inPoint!)}%`,
                width: `${Math.max(0.3, pct(s.outPoint!) - pct(s.inPoint!))}%`,
              } as CSSProperties
            }
            aria-hidden="true"
          />
        )}
        {marks.map(({ th, span: [a, b] }) => (
          <span
            key={th.id}
            className={`timeline-mark c-${th.color}${b > a ? ' range' : ''}${th.visibility === 'internal' ? ' internal' : ''}${th.status === 'resolved' ? ' resolved' : ''}${th.id === selected ? ' active' : ''}`}
            style={
              {
                left: `${pct(a)}%`,
                ...(b > a ? { width: `${Math.max(0.4, pct(b) - pct(a))}%` } : {}),
              } as CSSProperties
            }
            title={t('Comment {n} at {time}', { n: th.number, time: clock.thread(th) ?? '' })}
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect(th);
            }}
            aria-hidden="true"
          />
        ))}
        <span className="timeline-head" style={{ left: `${pct(now)}%` }} aria-hidden="true" />
        {hover && (
          <span className="timeline-hover" style={{ left: hover.x }} aria-hidden="true">
            {sprite && (
              <span
                className="timeline-thumb"
                style={{
                  width: sprite.sheet.tileW,
                  height: sprite.sheet.tileH,
                  backgroundImage: `url(${sprite.sheet.url})`,
                  backgroundPosition: `-${sprite.x}px -${sprite.y}px`,
                }}
              />
            )}
            <span className="timeline-time tabular">{clock.label(hover.pos)}</span>
          </span>
        )}
      </div>
    </div>
  );
}
