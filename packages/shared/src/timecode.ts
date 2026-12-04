// SPDX-License-Identifier: AGPL-3.0-only
// The time model for video and audio proofs (PRD A-2, ADR 0009). Video anchors are integer
// frames at a rational frame rate (fpsNum/fpsDen); audio anchors are milliseconds. Floats are
// only used to talk to media elements, never stored as an anchor.

/** Standard rates a measured rate snaps to (within 0.1%). */
export const STANDARD_RATES: ReadonlyArray<readonly [number, number]> = [
  [24000, 1001],
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [48, 1],
  [50, 1],
  [60000, 1001],
  [60, 1],
  [120, 1],
  [15, 1],
  [12, 1],
];

/**
 * Snap a measured frame rate to a standard rational one. Rates that match nothing (time-lapse,
 * odd phone rates) keep a millirate denominator, so frame maths stays integer.
 */
export function snapFps(fps: number): { num: number; den: number } {
  if (!(fps > 0) || !Number.isFinite(fps)) return { num: 25, den: 1 };
  for (const [num, den] of STANDARD_RATES)
    if (Math.abs(fps - num / den) / (num / den) < 0.001) return { num, den };
  return { num: Math.round(fps * 1000), den: 1000 };
}

/** Drop-frame timecode exists only for 29.97 and 59.94. */
export const supportsDropFrame = (num: number, den: number) =>
  den === 1001 && (num === 30000 || num === 60000);

export function framesToTimecode(
  frame: number,
  fpsNum: number,
  fpsDen: number,
  dropFrame: boolean,
): string {
  const nominal = Math.round(fpsNum / fpsDen);
  let f = Math.max(0, Math.floor(frame));
  if (dropFrame) {
    const drop = Math.round(nominal / 15); // 2 @ 29.97, 4 @ 59.94
    const per10 = nominal * 600 - drop * 9; // frames per 10 minutes
    const perMin = nominal * 60 - drop; // frames per dropped minute
    const d = Math.floor(f / per10);
    const m = f % per10;
    f += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / perMin) : 0);
  }
  const ff = f % nominal;
  const s = Math.floor(f / nominal);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}${dropFrame ? ';' : ':'}${p(ff)}`;
}

export function timecodeToFrames(tc: string, fpsNum: number, fpsDen: number): number {
  const dropFrame = tc.includes(';');
  const [hh = 0, mm = 0, ss = 0, ff = 0] = tc.split(/[:;]/).map(Number);
  const nominal = Math.round(fpsNum / fpsDen);
  const totalMin = hh * 60 + mm;
  let frames = (hh * 3600 + mm * 60 + ss) * nominal + ff;
  if (dropFrame) frames -= Math.round(nominal / 15) * (totalMin - Math.floor(totalMin / 10));
  return frames;
}

/** Seek target: the middle of the frame avoids landing on the previous frame's boundary. */
export const frameToSeekTime = (frame: number, n: number, d: number) => ((frame + 0.5) * d) / n;
/** The frame shown at media time `t` seconds. */
export const timeToFrame = (t: number, n: number, d: number) => Math.floor((t * n) / d + 1e-6);
/**
 * The frame a presented-frame timestamp belongs to (requestVideoFrameCallback's mediaTime). That
 * timestamp is the frame's start, but containers and browsers truncate it (WebM to the
 * millisecond, Chromium to the microsecond), so it can read just under the exact start: round
 * to the nearest frame, never floor.
 */
export const presentedFrame = (mediaTime: number, n: number, d: number) =>
  Math.max(0, Math.round((mediaTime * n) / d));
/** Start of a frame in milliseconds (for display and for audio-style anchors). */
export const frameToMs = (frame: number, n: number, d: number) => (frame * d * 1000) / n;

export type TimeDisplay = 'timecode' | 'frames' | 'seconds';

export interface FrameRate {
  num: number;
  den: number;
  dropFrame: boolean;
  /** Start timecode offset in frames (from the container's timecode track); display only. */
  startFrame: number;
}

/** Label for a frame in the chosen display. The frame number is always available separately. */
export function formatFrame(frame: number, rate: FrameRate, display: TimeDisplay): string {
  if (display === 'frames') return String(frame);
  if (display === 'seconds') return `${(frameToMs(frame, rate.num, rate.den) / 1000).toFixed(2)} s`;
  return framesToTimecode(frame + rate.startFrame, rate.num, rate.den, rate.dropFrame);
}

/** Audio clock: m:ss.mmm (h:mm:ss.mmm past an hour). */
export function formatMs(ms: number): string {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor(t / 60_000) % 60;
  const s = Math.floor(t / 1000) % 60;
  const r = t % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return h ? `${h}:${p(m)}:${p(s)}.${p(r, 3)}` : `${m}:${p(s)}.${p(r, 3)}`;
}

/** Human frame-rate label: 29.97, 23.976, 25. */
export const fpsLabel = (num: number, den: number) => String(Number((num / den).toFixed(3)));
