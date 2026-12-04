// SPDX-License-Identifier: AGPL-3.0-only
// Client-side media derivatives (ADR 0008, PRD §8.6): the server ships no video or audio
// decoders, so the uploader's browser (or the first teammate who opens the proof) reads the
// file with its own licensed decoders and sends a poster, scrub thumbnails, waveform peaks and
// metadata. Guests never do this. One run per version per browser; other tabs wait.
import { create } from 'zustand';
import {
  BROWSER_SAFE_CODECS,
  framesToTimecode,
  peaksBucketsPerSecond,
  peaksFromSamples,
  posterTimeMs,
  snapFps,
  SPRITE,
  spritePlan,
  spriteTileH,
  spriteTimeMs,
  type Version,
} from '@opensuite/proof-shared';
import { api } from '../api';
import { readMp4, type Mp4Info } from './mp4';
import { readWebmVideoTrack, webmCodec, type WebmTrack } from './webm';

interface DeriveState {
  /** Progress 0–1 by version id, while this browser prepares it. */
  running: Record<string, { progress: number; stage: string }>;
}
export const useDerive = create<DeriveState>(() => ({ running: {} }));

const set = (id: string, progress: number, stage: string) =>
  useDerive.setState((s) => ({ running: { ...s.running, [id]: { progress, stage } } }));
const done = (id: string) =>
  useDerive.setState((s) => {
    const running = { ...s.running };
    delete running[id];
    return { running };
  });

/** Audio over this size isn't decoded in the browser (memory); it gets no waveform. */
const PEAKS_MAX_BYTES = 200 * 1024 * 1024;
const LOCK = 'oproof.derive.';

const ulidish = () => {
  const a = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let s = '';
  for (let i = 0; i < 26; i++) s += a[Math.floor(Math.random() * 32)];
  return s;
};

function once<T extends Event>(el: EventTarget, ok: string, bad = 'error', ms = 30_000) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => finish(() => reject(new Error(`timeout waiting for ${ok}`))),
      ms,
    );
    const finish = (f: () => void) => {
      clearTimeout(timer);
      el.removeEventListener(ok, onOk);
      el.removeEventListener(bad, onBad);
      f();
    };
    const onOk = (e: Event) => finish(() => resolve(e as T));
    const onBad = () => finish(() => reject(new Error(bad)));
    el.addEventListener(ok, onOk);
    el.addEventListener(bad, onBad);
  });
}

/** Seek and wait until that frame is actually presented. */
async function seekTo(video: HTMLVideoElement, seconds: number) {
  const presented = new Promise<void>((resolve) => {
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => resolve());
    else resolve();
  });
  video.currentTime = Math.max(0, Math.min(seconds, Math.max(0, video.duration - 0.001)));
  await once(video, 'seeked');
  await Promise.race([presented, new Promise((r) => setTimeout(r, 500))]);
}

async function encode(canvas: HTMLCanvasElement): Promise<{ blob: Blob; ext: 'webp' | 'jpg' }> {
  const webp = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.8));
  if (webp?.type === 'image/webp') return { blob: webp, ext: 'webp' };
  // Safari encodes JPEG but not WebP.
  const jpg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
  if (!jpg) throw new Error('This browser can’t make preview images');
  return { blob: jpg, ext: 'jpg' };
}

/**
 * Frame rate when the container doesn't say (WebM without DefaultDuration): measured while
 * playing. Timestamps may be rounded to the millisecond and frames may be skipped, so count
 * frames per gap (multiples of the typical gap) and divide by the total span.
 */
async function measureFps(
  video: HTMLVideoElement,
): Promise<{ num: number; den: number; vfr: boolean }> {
  if (!('requestVideoFrameCallback' in video)) return { ...snapFps(25), vfr: false };
  video.muted = true;
  await seekTo(video, 0);
  const times: number[] = [];
  await new Promise<void>((resolve) => {
    const stop = setTimeout(resolve, 8000);
    const tick = (_n: number, meta: VideoFrameCallbackMetadata) => {
      times.push(meta.mediaTime);
      if (times.length >= 121) {
        clearTimeout(stop);
        return resolve();
      }
      video.requestVideoFrameCallback(tick);
    };
    video.requestVideoFrameCallback(tick);
    void video.play().catch(resolve);
  });
  video.pause();
  const deltas = times
    .slice(1)
    .map((t, i) => t - times[i]!)
    .filter((d) => d > 0);
  if (deltas.length < 5) return { ...snapFps(25), vfr: false };
  const sorted = [...deltas].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  let frames = 0;
  let odd = 0;
  for (const d of deltas) {
    const k = Math.max(1, Math.round(d / median));
    frames += k;
    // Millisecond rounding moves a gap by at most 1 ms; anything more is a real change.
    if (Math.abs(d - k * median) > 0.0015 + median * 0.05) odd++;
  }
  const span = times[times.length - 1]! - times[0]!;
  return { ...snapFps(frames / span), vfr: odd > deltas.length * 0.2 };
}

async function putFile(
  versionId: string,
  rev: string,
  name: string,
  body: Blob | string,
  type: string,
) {
  await api.putRaw(`/versions/${versionId}/derivatives/${rev}/${name}`, body, type);
}

async function run(v: Version, signal: AbortSignal) {
  const id = v.id;
  const url = v.playUrl!;
  set(id, 0.02, 'reading');
  const isMp4 = /mp4|quicktime|m4a|x-m4v/.test(v.mime);
  let mp4: Mp4Info | null = null;
  if (isMp4) mp4 = await readMp4(url, v.size, signal).catch(() => null);
  let webm: WebmTrack | null = null;
  if (/webm|matroska/.test(v.mime)) {
    const head = await fetch(url, {
      credentials: 'same-origin',
      headers: { Range: `bytes=0-${Math.min(v.size, 256 * 1024) - 1}` },
      signal,
    })
      .then((r) => r.arrayBuffer())
      .catch(() => null);
    webm = head ? readWebmVideoTrack(new Uint8Array(head)) : null;
  }

  const isVideo = v.viewer === 'video' && (mp4 ? !!mp4.video : true);
  const el = document.createElement(isVideo ? 'video' : 'audio');
  el.preload = 'auto';
  el.muted = true;
  el.crossOrigin = 'use-credentials';
  (el as HTMLVideoElement).playsInline = true;
  el.src = url;
  try {
    await once(el, 'loadedmetadata', 'error');
  } catch {
    const codec = mp4?.video?.codec ?? mp4?.audio?.codec ?? v.mime;
    await api.post(`/versions/${id}/derivatives`, { unplayable: { codec } });
    return;
  }
  const video = el as HTMLVideoElement;
  const hasVideo = isVideo && video.videoWidth > 0;
  const durationMs = Math.round(
    (Number.isFinite(el.duration) ? el.duration * 1000 : 0) || mp4?.durationMs || 0,
  );
  if (!durationMs) throw new Error('This file has no duration');
  // A video track this browser can't decode plays as audio only: say so instead.
  if (isVideo && !hasVideo && mp4?.video) {
    await api.post(`/versions/${id}/derivatives`, { unplayable: { codec: mp4.video.codec } });
    return;
  }

  let rate: { num: number; den: number; vfr: boolean } | null = null;
  if (hasVideo)
    rate = mp4?.video
      ? { num: mp4.video.fpsNum, den: mp4.video.fpsDen, vfr: mp4.video.vfr }
      : webm?.defaultDurationNs
        ? { ...snapFps(1e9 / webm.defaultDurationNs), vfr: false }
        : await measureFps(video);
  set(id, 0.1, 'poster');

  const rev = ulidish();
  let imageFormat: 'webp' | 'jpg' = 'webp';
  let poster = false;
  let spriteCount = 0;
  if (hasVideo) {
    const w = video.videoWidth;
    const h = video.videoHeight;
    // Poster.
    const scale = Math.min(1, 1920 / w);
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale);
    c.height = Math.round(h * scale);
    await seekTo(video, posterTimeMs(durationMs) / 1000);
    c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
    const p = await encode(c);
    imageFormat = p.ext;
    await putFile(id, rev, `poster.${p.ext}`, p.blob, p.blob.type);
    poster = true;

    // Scrub thumbnails: sheets of 10 × 10.
    const plan = spritePlan(durationMs);
    const tileH = spriteTileH(w, h);
    const per = SPRITE.cols * SPRITE.rows;
    for (let s = 0; s < plan.sheets; s++) {
      if (signal.aborted) throw new Error('aborted');
      const tiles = Math.min(per, plan.count - s * per);
      const sheet = document.createElement('canvas');
      sheet.width = Math.min(SPRITE.cols, tiles) * SPRITE.tileW;
      sheet.height = Math.ceil(tiles / SPRITE.cols) * tileH;
      const ctx = sheet.getContext('2d')!;
      for (let j = 0; j < tiles; j++) {
        const i = s * per + j;
        await seekTo(video, spriteTimeMs(i, plan.intervalMs) / 1000);
        ctx.drawImage(
          video,
          (j % SPRITE.cols) * SPRITE.tileW,
          Math.floor(j / SPRITE.cols) * tileH,
          SPRITE.tileW,
          tileH,
        );
        set(id, 0.1 + 0.8 * ((i + 1) / plan.count), 'thumbnails');
      }
      const enc = await encode(sheet);
      if (enc.ext !== imageFormat) throw new Error('Mixed image formats');
      await putFile(id, rev, `sprite-${s}.${enc.ext}`, enc.blob, enc.blob.type);
      spriteCount++;
    }
  }

  // Waveform peaks for audio (video shows thumbnails instead).
  let peaks = false;
  if (!hasVideo && v.size <= PEAKS_MAX_BYTES) {
    set(id, 0.3, 'waveform');
    try {
      const data = await (await fetch(url, { credentials: 'same-origin', signal })).arrayBuffer();
      const ac = new OfflineAudioContext(1, 1, 44100);
      const buf = await ac.decodeAudioData(data);
      const bps = peaksBucketsPerSecond(durationMs);
      const channels: number[][] = [];
      for (let ch = 0; ch < Math.min(2, buf.numberOfChannels); ch++)
        channels.push(peaksFromSamples(buf.getChannelData(ch), buf.sampleRate, bps));
      // Decoders pad or trim; the server checks against this duration.
      await putFile(
        id,
        rev,
        'peaks.json',
        JSON.stringify({ bucketsPerSecond: bps, channels }),
        'application/json',
      );
      peaks = true;
    } catch {
      peaks = false;
    }
  }
  set(id, 0.95, 'saving');

  const tc = mp4?.timecode;
  const startTimecode =
    hasVideo && tc && rate && tc.startFrame > 0
      ? framesToTimecode(tc.startFrame, rate.num, rate.den, tc.dropFrame)
      : hasVideo && tc && rate
        ? tc.dropFrame
          ? '00:00:00;00'
          : '00:00:00:00'
        : null;
  await api.post(`/versions/${id}/derivatives`, {
    rev,
    poster,
    imageFormat,
    spriteCount,
    peaks,
    media: {
      durationMs,
      hasVideo,
      hasAudio: mp4 ? !!mp4.audio : true,
      width: hasVideo ? video.videoWidth : null,
      height: hasVideo ? video.videoHeight : null,
      fpsNum: rate?.num ?? null,
      fpsDen: rate?.den ?? null,
      frameCount: hasVideo && mp4?.video ? mp4.video.frameCount : null,
      dropFrame: !!tc?.dropFrame,
      startTimecode,
      vfr: !!rate?.vfr,
      videoCodec: mp4?.video?.codec ?? (hasVideo ? webmCodec(webm?.codec ?? null) : null),
      audioCodec: mp4?.audio?.codec ?? null,
      rotation: mp4?.video?.rotation ?? 0,
    },
  });
  el.removeAttribute('src');
  el.load();
}

const inFlight = new Map<string, AbortController>();

/**
 * Prepare a video or audio version here if it's waiting for a browser. Safe to call often:
 * one run per version, and another tab that's already on it (a fresh lock) is left alone.
 */
export function ensureDerived(v: Version) {
  if (v.renderStatus !== 'needs_client' || !v.playUrl || inFlight.has(v.id)) return;
  const lock = Number(localStorage.getItem(LOCK + v.id) ?? 0);
  if (Date.now() - lock < 30_000) return;
  const ctl = new AbortController();
  inFlight.set(v.id, ctl);
  const beat = setInterval(() => localStorage.setItem(LOCK + v.id, String(Date.now())), 10_000);
  localStorage.setItem(LOCK + v.id, String(Date.now()));
  void run(v, ctl.signal)
    .catch((err) => console.warn('media previews failed', err))
    .finally(() => {
      clearInterval(beat);
      localStorage.removeItem(LOCK + v.id);
      inFlight.delete(v.id);
      done(v.id);
    });
}

/** After an upload: wait for the server to sniff it, then prepare it if it's media. */
export async function deriveAfterUpload(versionId: string) {
  for (let i = 0; i < 40; i++) {
    const v = await api.get<Version>(`/versions/${versionId}`).catch(() => null);
    if (!v) return;
    if (v.renderStatus === 'needs_client') return ensureDerived(v);
    if (v.renderStatus !== 'queued' && v.renderStatus !== 'processing') return;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/** The codec can't play in browsers at all (not just this one). */
export const needsServerHelp = (codec: string) => !BROWSER_SAFE_CODECS.test(codec);
