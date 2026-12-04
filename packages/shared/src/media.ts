// SPDX-License-Identifier: AGPL-3.0-only
// Shapes of the video and audio derivatives (PRD §8.6, ADR 0008). Both producers, the
// uploader's browser and an admin-supplied ffmpeg, follow these plans, so the viewer and the
// server's validation don't care who made them.
import { z } from 'zod';
import type { Peaks } from './entities.js';

/** Scrub thumbnails: one per second, at most 1,000, 100 per sheet (10 × 10), 160 px wide. */
export const SPRITE = { maxCount: 1000, cols: 10, rows: 10, tileW: 160 } as const;

export function spritePlan(durationMs: number) {
  const count = Math.max(1, Math.min(SPRITE.maxCount, Math.ceil(durationMs / 1000)));
  return {
    count,
    intervalMs: durationMs / count,
    sheets: Math.ceil(count / (SPRITE.cols * SPRITE.rows)),
  };
}

/** Height of a scrub thumbnail for a frame of w × h (even, at least 2). */
export const spriteTileH = (w: number, h: number) =>
  Math.max(2, Math.round((SPRITE.tileW * h) / Math.max(1, w) / 2) * 2);

/** Where scrub thumbnail `i` is taken from, in milliseconds (the middle of its interval). */
export const spriteTimeMs = (i: number, intervalMs: number) => (i + 0.5) * intervalMs;

/** Waveform resolution: 50 buckets a second, fewer for long files (≤ 100,000 buckets). */
export function peaksBucketsPerSecond(durationMs: number) {
  const s = Math.max(0.001, durationMs / 1000);
  return Math.max(1, Math.min(50, Math.floor(100_000 / s)));
}

/** Poster frame: 10% in, or the first frame for clips under 2 s. */
export const posterTimeMs = (durationMs: number) => (durationMs < 2000 ? 0 : durationMs * 0.1);

const peaksSchema = z.object({
  bucketsPerSecond: z.number().int().min(1).max(1000),
  channels: z
    .array(z.array(z.number().int().min(-128).max(127)).max(2_000_000))
    .min(1)
    .max(8),
});

/**
 * Check peaks against the duration: right resolution, and about as many buckets as the
 * duration needs (decoders pad or trim a little at either end).
 */
export function validatePeaks(input: unknown, durationMs: number): Peaks | null {
  const r = peaksSchema.safeParse(input);
  if (!r.success) return null;
  const p = r.data;
  const want = Math.ceil((durationMs / 1000) * p.bucketsPerSecond);
  for (const ch of p.channels) {
    if (ch.length % 2) return null;
    const got = ch.length / 2;
    if (Math.abs(got - want) > Math.max(4, want * 0.05)) return null;
  }
  return p;
}

/** Reduce samples (−1…1) to interleaved min/max pairs scaled to −127…127. */
export function peaksFromSamples(samples: ArrayLike<number>, sampleRate: number, bps: number) {
  const per = sampleRate / bps;
  const buckets = Math.ceil(samples.length / per);
  const out = new Array<number>(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor(b * per);
    const to = Math.min(samples.length, Math.floor((b + 1) * per));
    let lo = 0;
    let hi = 0;
    for (let i = from; i < to; i++) {
      const v = samples[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    out[b * 2] = Math.max(-127, Math.round(lo * 127));
    out[b * 2 + 1] = Math.min(127, Math.round(hi * 127));
  }
  return out;
}

/** Codecs current browsers play; anything else needs ffmpeg or a different export. */
export const BROWSER_SAFE_CODECS =
  /^(avc1|avc3|h264|vp8|vp9|vp09|av01|av1|mp4a|aac|opus|vorbis|mp3|flac|pcm|alac)/i;

/** What the client reports when it read a media file (POST /versions/:id/derivatives). */
export const MediaInfoInput = z.object({
  durationMs: z
    .number()
    .int()
    .min(1)
    .max(48 * 3600 * 1000),
  hasVideo: z.boolean(),
  hasAudio: z.boolean(),
  width: z.number().int().min(1).max(16384).nullable(),
  height: z.number().int().min(1).max(16384).nullable(),
  fpsNum: z.number().int().min(1).max(1_000_000).nullable(),
  fpsDen: z.number().int().min(1).max(100_000).nullable(),
  /** Exact count from the container's sample table when known; else derived from duration. */
  frameCount: z.number().int().min(1).max(10_000_000).nullable().default(null),
  dropFrame: z.boolean().default(false),
  startTimecode: z
    .string()
    .regex(/^\d{2}:\d{2}:\d{2}[:;]\d{2,3}$/)
    .nullable()
    .default(null),
  vfr: z.boolean().default(false),
  videoCodec: z.string().max(64).nullable(),
  audioCodec: z.string().max(64).nullable(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
});

export const DerivativesInput = z.union([
  z.object({
    /** The client-chosen revision the files were PUT under (a ULID). */
    rev: z.string().regex(/^[0-9A-Z]{26}$/),
    media: MediaInfoInput,
    poster: z.boolean(),
    /** Image format of the poster and sprite sheets (Safari can't encode WebP). */
    imageFormat: z.enum(['webp', 'jpg']).default('webp'),
    /** Number of sprite sheets uploaded (sprite-0.webp …). */
    spriteCount: z.number().int().min(0).max(SPRITE.maxCount),
    peaks: z.boolean(),
  }),
  z.object({
    /** This browser can't decode the file: name the codec so the UI can say what to do. */
    unplayable: z.object({ codec: z.string().max(64) }),
  }),
]);
