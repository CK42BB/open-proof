// SPDX-License-Identifier: AGPL-3.0-only
// Time labels for the player, the timeline and the comments list, in the person's chosen
// display (timecode, frames or seconds; PRD V-4). The frame number is always available.
import {
  formatFrame,
  formatMs,
  timecodeToFrames,
  type FrameRate,
  type Thread,
  type TimeDisplay,
  type Version,
} from '@opensuite/proof-shared';
import { t } from '../../lib/i18n';

export function rateOf(v: Version): FrameRate | null {
  const m = v.media;
  if (!m?.hasVideo || !m.fpsNum || !m.fpsDen) return null;
  return {
    num: m.fpsNum,
    den: m.fpsDen,
    dropFrame: m.dropFrame,
    startFrame: m.startTimecode ? timecodeToFrames(m.startTimecode, m.fpsNum, m.fpsDen) : 0,
  };
}

export interface Clock {
  /** A position: frames for video, milliseconds for audio. */
  label(pos: number): string;
  /** Spoken and tooltip form, with the frame number for video. */
  long(pos: number): string;
  /** Label for a thread's anchor, or null when it isn't timed. */
  thread(th: Thread): string | null;
}

export function clockFor(v: Version, display: TimeDisplay): Clock {
  const rate = rateOf(v);
  if (rate) {
    const label = (f: number) => formatFrame(f, rate, display);
    const long = (f: number) =>
      display === 'frames'
        ? t('frame {n}', { n: f })
        : t('{time}, frame {n}', { time: label(f), n: f });
    return {
      label,
      long,
      thread: (th) =>
        th.frames
          ? th.frames.end > th.frames.start
            ? t('{a} to {b}', { a: label(th.frames.start), b: label(th.frames.end) })
            : label(th.frames.start)
          : th.ms
            ? formatMs(th.ms.start)
            : null,
    };
  }
  return {
    label: formatMs,
    long: formatMs,
    thread: (th) =>
      th.ms
        ? th.ms.end > th.ms.start
          ? t('{a} to {b}', { a: formatMs(th.ms.start), b: formatMs(th.ms.end) })
          : formatMs(th.ms.start)
        : null,
  };
}

/** Where a thread sits on the timeline: [start, end] in the player's units, or null. */
export function spanOf(th: Thread, isVideo: boolean): [number, number] | null {
  if (isVideo && th.frames) return [th.frames.start, th.frames.end];
  if (!isVideo && th.ms) return [th.ms.start, th.ms.end];
  return null;
}
