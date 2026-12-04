// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  DerivativesInput,
  peaksBucketsPerSecond,
  peaksFromSamples,
  posterTimeMs,
  spritePlan,
  spriteTileH,
  validatePeaks,
} from './media.js';

describe('media derivative plans', () => {
  it('plans one scrub thumbnail a second, capped at 1,000', () => {
    expect(spritePlan(60_000)).toEqual({ count: 60, intervalMs: 1000, sheets: 1 });
    expect(spritePlan(500)).toEqual({ count: 1, intervalMs: 500, sheets: 1 });
    expect(spritePlan(3_600_000)).toMatchObject({ count: 1000, intervalMs: 3600, sheets: 10 });
    expect(spriteTileH(1920, 1080)).toBe(90);
    expect(spriteTileH(1080, 1920)).toBe(284);
  });

  it('picks waveform resolution and poster time', () => {
    expect(peaksBucketsPerSecond(60_000)).toBe(50);
    expect(peaksBucketsPerSecond(3_600_000)).toBe(27);
    expect(posterTimeMs(1000)).toBe(0);
    expect(posterTimeMs(60_000)).toBe(6000);
  });

  it('reduces samples to min/max pairs', () => {
    const s = [0, 0.5, -1, 1, 0.25, -0.25];
    expect(peaksFromSamples(s, 6, 2)).toEqual([-127, 64, -32, 127]);
  });

  it('validates peaks against the duration', () => {
    const ch = new Array(50 * 10 * 2).fill(0);
    expect(validatePeaks({ bucketsPerSecond: 50, channels: [ch] }, 10_000)).not.toBeNull();
    expect(validatePeaks({ bucketsPerSecond: 50, channels: [ch] }, 20_000)).toBeNull();
    expect(validatePeaks({ bucketsPerSecond: 50, channels: [[1, 2, 3]] }, 60)).toBeNull();
    expect(validatePeaks({ bucketsPerSecond: 50, channels: [[300, 0]] }, 20)).toBeNull();
    expect(validatePeaks('nope', 10)).toBeNull();
  });

  it('accepts either derivatives or an unplayable report', () => {
    expect(DerivativesInput.safeParse({ unplayable: { codec: 'apcn' } }).success).toBe(true);
    const ok = DerivativesInput.safeParse({
      rev: '01JABCDEFGHJKMNPQRSTVWXYZ0',
      poster: true,
      spriteCount: 1,
      peaks: false,
      media: {
        durationMs: 60_060,
        hasVideo: true,
        hasAudio: false,
        width: 1920,
        height: 1080,
        fpsNum: 30000,
        fpsDen: 1001,
        dropFrame: true,
        startTimecode: '00:00:00;00',
        videoCodec: 'vp09.00.10.08',
        audioCodec: null,
      },
    });
    expect(ok.success).toBe(true);
  });
});
