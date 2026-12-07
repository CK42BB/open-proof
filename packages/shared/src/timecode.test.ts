// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  formatFrame,
  formatMs,
  fpsLabel,
  frameToMs,
  frameToSeekTime,
  presentedFrame,
  framesToTimecode,
  snapFps,
  supportsDropFrame,
  timeToFrame,
  timecodeToFrames,
} from './timecode.js';

const RATES = [
  { name: '29.97 DF', n: 30000, d: 1001, df: true },
  { name: '59.94 DF', n: 60000, d: 1001, df: true },
  { name: '29.97 NDF', n: 30000, d: 1001, df: false },
  { name: '23.976', n: 24000, d: 1001, df: false },
  { name: '25', n: 25, d: 1, df: false },
];

describe('timecode', () => {
  it('knows the reference drop-frame values', () => {
    expect(framesToTimecode(0, 30000, 1001, true)).toBe('00:00:00;00');
    expect(framesToTimecode(1799, 30000, 1001, true)).toBe('00:00:59;29');
    expect(framesToTimecode(1800, 30000, 1001, true)).toBe('00:01:00;02');
    expect(framesToTimecode(17982, 30000, 1001, true)).toBe('00:10:00;00');
    expect(framesToTimecode(3600, 60000, 1001, true)).toBe('00:01:00;04');
    expect(framesToTimecode(1799, 24000, 1001, false)).toBe('00:01:14:23');
    expect(framesToTimecode(90000, 25, 1, false)).toBe('01:00:00:00');
  });

  for (const r of RATES)
    it(`round-trips every frame up to 200,000 at ${r.name}`, () => {
      let prev = '';
      for (let f = 0; f <= 200_000; f++) {
        const tc = framesToTimecode(f, r.n, r.d, r.df);
        if (tc === prev) throw new Error(`duplicate timecode ${tc} at ${f}`);
        prev = tc;
        const back = timecodeToFrames(tc, r.n, r.d);
        if (back !== f) throw new Error(`${r.name}: ${f} → ${tc} → ${back}`);
      }
    });

  it('never shows a dropped frame label', () => {
    for (let f = 0; f < 60_000; f++) {
      const tc = framesToTimecode(f, 30000, 1001, true);
      const [, mm, ss, ff] = tc.split(/[:;]/).map(Number);
      if (ss === 0 && ff! < 2 && mm! % 10 !== 0) throw new Error(`dropped label ${tc}`);
    }
  });

  it('seeks to the middle of a frame and reads it back', () => {
    for (const r of RATES)
      for (const f of [0, 1, 2, 299, 1799, 107_891]) {
        expect(timeToFrame(frameToSeekTime(f, r.n, r.d), r.n, r.d)).toBe(f);
        // The exact start of a frame is that frame, not the one before (float noise).
        expect(timeToFrame((f * r.d) / r.n, r.n, r.d)).toBe(f);
      }
  });

  it('reads presented frames from truncated timestamps', () => {
    // Measured in Chromium: frame 1799 at 29.97 reports 60.02663 (exact 60.0266333…).
    expect(presentedFrame(60.02663, 30000, 1001)).toBe(1799);
    // WebM keeps milliseconds: frame 1799 at 23.976 reports 75.033 (exact 75.0334…).
    expect(presentedFrame(75.033, 24000, 1001)).toBe(1799);
    for (const r of RATES)
      for (let f = 0; f < 200_000; f += 7) {
        const exact = (f * r.d) / r.n;
        const ms = Math.floor(exact * 1000) / 1000;
        const us = Math.floor(exact * 1e6) / 1e6;
        if (presentedFrame(ms, r.n, r.d) !== f || presentedFrame(us, r.n, r.d) !== f)
          throw new Error(`${r.name}: frame ${f}`);
      }
  });

  it('snaps measured rates to standard rationals', () => {
    expect(snapFps(29.97)).toEqual({ num: 30000, den: 1001 });
    expect(snapFps(23.976)).toEqual({ num: 24000, den: 1001 });
    expect(snapFps(59.94006)).toEqual({ num: 60000, den: 1001 });
    expect(snapFps(25.01)).toEqual({ num: 25, den: 1 });
    expect(snapFps(17.3)).toEqual({ num: 17300, den: 1000 });
    expect(snapFps(0)).toEqual({ num: 25, den: 1 });
    expect(snapFps(Number.NaN)).toEqual({ num: 25, den: 1 });
    expect(supportsDropFrame(30000, 1001)).toBe(true);
    expect(supportsDropFrame(24000, 1001)).toBe(false);
    expect(fpsLabel(30000, 1001)).toBe('29.97');
    expect(fpsLabel(24000, 1001)).toBe('23.976');
  });

  it('formats every display', () => {
    const rate = { num: 30000, den: 1001, dropFrame: true, startFrame: 0 };
    expect(formatFrame(1800, rate, 'timecode')).toBe('00:01:00;02');
    expect(formatFrame(1800, rate, 'frames')).toBe('1800');
    expect(formatFrame(1800, rate, 'seconds')).toBe('60.06 s');
    expect(formatFrame(0, { ...rate, startFrame: 107_892 }, 'timecode')).toBe('01:00:00;00');
    expect(frameToMs(25, 25, 1)).toBe(1000);
    expect(formatMs(61_234)).toBe('1:01.234');
    expect(formatMs(3_600_000)).toBe('1:00:00.000');
    expect(formatMs(-5)).toBe('0:00.000');
  });
});
