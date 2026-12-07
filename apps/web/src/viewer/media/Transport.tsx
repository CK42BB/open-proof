// SPDX-License-Identifier: AGPL-3.0-only
// Transport controls (PRD V-4): play and pause, frame steps, speed, in/out and loop, the time
// display, volume and full screen. Every control is a named button with its shortcut; the
// shortcuts themselves live in the viewer's key handler and the ? overlay.
import {
  ChevronFirst,
  ChevronLast,
  Expand,
  MessageSquarePlus,
  Pause,
  Play,
  Repeat,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Me, TimeDisplay } from '@opensuite/proof-shared';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { useStore } from '../../lib/store';
import type { Player } from './player';
import type { Clock } from './time';

const RATES = [0.25, 0.5, 1, 1.5, 2];
const DISPLAYS: TimeDisplay[] = ['timecode', 'frames', 'seconds'];
const DISPLAY_NAMES: Record<TimeDisplay, () => string> = {
  timecode: () => t('Showing timecode'),
  frames: () => t('Showing frame numbers'),
  seconds: () => t('Showing seconds'),
};
/** Speeds in the person's number format: 0.25×, 1.5×. */
export const speedLabel = (r: number) =>
  t('{n}×', { n: new Intl.NumberFormat(navigator.language).format(r) });

export function useTimeDisplay(): [TimeDisplay, (d: TimeDisplay) => void] {
  const me = useStore((s) => s.me);
  const display = me?.preferences.timeDisplay ?? 'timecode';
  const set = (d: TimeDisplay) => {
    if (!me) return;
    useStore.setState({ me: { ...me, preferences: { ...me.preferences, timeDisplay: d } } });
    void api
      .patch<Me>('/me', { preferences: { timeDisplay: d } })
      .then((m) => useStore.setState({ me: m }))
      .catch(() => {});
  };
  return [display, set];
}

export function Transport({
  player,
  clock,
  onComment,
  canComment,
  fullscreenTarget,
  say,
}: {
  player: Player;
  clock: Clock;
  onComment: () => void;
  canComment: boolean;
  fullscreenTarget?: () => HTMLElement | null;
  say: (text: string) => void;
}) {
  const inBtn = useRef<HTMLButtonElement>(null);
  const [full, setFull] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const s = player.state;
  const [display, setDisplay] = useTimeDisplay();
  const isVideo = player.isVideo;
  const now = isVideo ? s.frame : s.ms;
  const end = isVideo ? player.frameCount - 1 : player.durationMs;
  const hasRange = s.inPoint !== null && s.outPoint !== null;
  const signedIn = !!useStore((x) => x.me);

  return (
    <div className="transport" role="group" aria-label={t('Playback')}>
      <button
        type="button"
        className="icon-btn"
        aria-label={isVideo ? t('Previous frame (,)') : t('Back 0.1 s (,)')}
        title={isVideo ? t('Previous frame (,)') : t('Back 0.1 s (,)')}
        onClick={() => player.step(-1)}
      >
        <ChevronFirst size={20} strokeWidth={1.75} />
      </button>
      <button
        type="button"
        className="icon-btn play-btn"
        aria-label={s.playing ? t('Pause (Space or K)') : t('Play (Space or L)')}
        title={s.playing ? t('Pause (Space or K)') : t('Play (Space or L)')}
        onClick={() => player.toggle()}
      >
        {s.playing ? <Pause size={20} strokeWidth={1.75} /> : <Play size={20} strokeWidth={1.75} />}
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={isVideo ? t('Next frame (.)') : t('Forward 0.1 s (.)')}
        title={isVideo ? t('Next frame (.)') : t('Forward 0.1 s (.)')}
        onClick={() => player.step(1)}
      >
        <ChevronLast size={20} strokeWidth={1.75} />
      </button>
      {s.shuttle !== 0 && Math.abs(s.shuttle) !== 1 && (
        <span className="tag tabular" aria-hidden="true">
          {s.shuttle < 0 ? `◀ ${speedLabel(-s.shuttle)}` : `${speedLabel(s.shuttle)} ▶`}
        </span>
      )}
      {isVideo && signedIn ? (
        <button
          type="button"
          className="btn btn-sm tabular time-display"
          title={t('Frame {n}. Click to switch between timecode, frames and seconds.', {
            n: s.frame,
          })}
          aria-label={t('{time} / {end}, frame {n}. Switch the time display', {
            time: clock.label(now),
            end: clock.label(end),
            n: s.frame,
          })}
          onClick={() => {
            const next = DISPLAYS[(DISPLAYS.indexOf(display) + 1) % DISPLAYS.length]!;
            setDisplay(next);
            say(DISPLAY_NAMES[next]());
          }}
        >
          {clock.label(now)} <span className="muted">/ {clock.label(end)}</span>
        </button>
      ) : (
        <span
          className="tabular small time-display"
          title={isVideo ? t('Frame {n}', { n: s.frame }) : undefined}
        >
          {clock.label(now)} <span className="muted">/ {clock.label(end)}</span>
        </span>
      )}
      <span className="grow" />
      <div className="row range-controls" role="group" aria-label={t('Range')}>
        <button
          ref={inBtn}
          type="button"
          className={`btn btn-sm${s.inPoint !== null ? ' active' : ''}`}
          aria-label={
            s.inPoint !== null
              ? t('In, set at {time} (I)', { time: clock.long(s.inPoint) })
              : t('In: mark the start of a range (I)')
          }
          title={t('Mark in (I)')}
          onClick={() => markIn(player, clock, say)}
        >
          {t('In')}
        </button>
        <button
          type="button"
          className={`btn btn-sm${s.outPoint !== null ? ' active' : ''}`}
          aria-label={
            s.outPoint !== null
              ? t('Out, set at {time} (O)', { time: clock.long(s.outPoint) })
              : t('Out: mark the end of a range (O)')
          }
          title={t('Mark out (O)')}
          onClick={() => markOut(player, clock, say)}
        >
          {t('Out')}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-pressed={s.loop}
          disabled={!hasRange}
          aria-label={t('Loop the range')}
          title={t('Loop the range')}
          onClick={() => player.setLoop(!s.loop)}
        >
          <Repeat size={18} strokeWidth={1.75} />
        </button>
        {(s.inPoint !== null || s.outPoint !== null) && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('Clear the range')}
            title={t('Clear the range')}
            onClick={() => {
              player.clearMarks();
              say(t('Range cleared'));
              inBtn.current?.focus();
            }}
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        )}
      </div>
      <label className="row small rate">
        <span className="sr-only">{t('Speed')}</span>
        <select
          value={s.rate}
          aria-label={t('Speed')}
          onChange={(e) => player.setRate(Number(e.target.value))}
        >
          {RATES.map((r) => (
            <option key={r} value={r}>
              {speedLabel(r)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="icon-btn"
        aria-pressed={s.muted}
        aria-label={t('Mute (M)')}
        title={s.muted ? t('Unmute (M)') : t('Mute (M)')}
        onClick={() => player.setMuted(!s.muted)}
      >
        {s.muted ? (
          <VolumeX size={18} strokeWidth={1.75} />
        ) : (
          <Volume2 size={18} strokeWidth={1.75} />
        )}
      </button>
      <input
        type="range"
        className="volume hide-narrow"
        min={0}
        max={1}
        step={0.05}
        value={s.muted ? 0 : s.volume}
        aria-label={t('Volume')}
        aria-valuetext={t('{n}%', { n: Math.round((s.muted ? 0 : s.volume) * 100) })}
        onChange={(e) => player.setVolume(Number(e.target.value))}
      />
      {fullscreenTarget && (
        <button
          type="button"
          className="icon-btn"
          aria-label={full ? t('Exit full screen') : t('Full screen')}
          title={full ? t('Exit full screen') : t('Full screen')}
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void fullscreenTarget()?.requestFullscreen?.();
          }}
        >
          <Expand size={18} strokeWidth={1.75} />
        </button>
      )}
      {canComment && (
        <button type="button" className="btn btn-sm" onClick={onComment}>
          <MessageSquarePlus size={16} strokeWidth={1.75} aria-hidden="true" />{' '}
          <span className="hide-narrow">
            {hasRange
              ? t('Comment on the range')
              : isVideo
                ? t('Comment on this frame')
                : t('Comment here')}
          </span>
        </button>
      )}
    </div>
  );
}

export function markIn(player: Player, clock: Clock, say: (text: string) => void) {
  player.markIn();
  const pos = Math.round(player.position());
  say(t('In point at {time}', { time: clock.long(pos) }));
}

export function markOut(player: Player, clock: Clock, say: (text: string) => void) {
  player.markOut();
  const pos = Math.round(player.position());
  say(t('Out point at {time}', { time: clock.long(pos) }));
}
