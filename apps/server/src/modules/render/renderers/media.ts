// SPDX-License-Identifier: AGPL-3.0-only
// Video and audio with an admin-supplied ffmpeg (ADR 0008, PRD F-6–F-8). Without one, the
// uploader's browser makes the same derivatives; this path follows the same plans
// (packages/shared/src/media.ts), so the viewer can't tell who made them:
//   metadata (ffprobe) · poster · scrub thumbnail sheets · waveform peaks · and a VP9/Opus WebM
//   proxy when browsers can't play the original (or the admin always wants one).
// ffmpeg and ffprobe run as separate programs with argument arrays, never through a shell.
// Every ffmpeg call writes progress to a pipe, so if the worker is killed (timeout, memory),
// ffmpeg's next write fails and it exits instead of running on as an orphan.
import { spawn } from 'node:child_process';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  BROWSER_SAFE_CODECS,
  peaksBucketsPerSecond,
  posterTimeMs,
  snapFps,
  SPRITE,
  spritePlan,
  spriteTileH,
  supportsDropFrame,
  type MediaInfo,
} from '@opensuite/proof-shared';
import type { Format } from '../sniff.js';
import { RenderError, type OutFile, type Progress, type RenderOutput } from '../types.js';

export interface FfmpegPaths {
  ffmpeg: string;
  ffprobe: string;
  alwaysProxy: boolean;
}

/** Peaks are decoded at bucketsPerSecond × this many samples, so buckets split evenly. */
const SAMPLES_PER_BUCKET = 160;
const POSTER_MAX_W = 1920;

interface RunOpts {
  /** Receives stdout chunks (peaks decoding). */
  onData?: (chunk: Buffer) => void;
  /** Total duration, to turn ffmpeg's out_time into a 0–1 fraction. */
  durationMs?: number;
  onProgress?: (fraction: number) => void;
}

function run(bin: string, args: string[], opts: RunOpts = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      if (opts.onData) return opts.onData(d);
      out += d.toString();
      // ffmpeg -progress lines: out_time_us=…
      if (opts.onProgress && opts.durationMs) {
        const m = /out_time_us=(\d+)/g;
        let last: RegExpExecArray | null = null;
        for (let x = m.exec(out); x; x = m.exec(out)) last = x;
        if (last) opts.onProgress(Math.min(1, Number(last[1]) / 1000 / opts.durationMs));
        if (out.length > 65536) out = out.slice(-4096);
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-4000);
    });
    child.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'ENOENT' || e.code === 'EACCES'
          ? new RenderError('needs_ffmpeg', { reason: `${path.basename(bin)} not found` })
          : new RenderError('crashed', { reason: e.message.slice(0, 200) }),
      ),
    );
    child.on('close', (code) => {
      if (code === 0) return resolve(out);
      const line = err.trim().split('\n').pop()?.slice(0, 200) ?? '';
      if (/Unknown encoder|Encoder not found/i.test(err))
        return reject(new RenderError('needs_ffmpeg', { reason: line }));
      reject(new RenderError('corrupt', { reason: line || `exit ${code}` }));
    });
  });
}

// ----- ffprobe → MediaInfo -----

interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  codec_tag_string?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  nb_frames?: string;
  duration?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}
interface Probe {
  streams?: ProbeStream[];
  format?: { duration?: string; tags?: Record<string, string> };
}

const ratio = (s: string | undefined) => {
  const m = /^(\d+)\/(\d+)$/.exec(s ?? '');
  if (!m || m[2] === '0') return 0;
  return Number(m[1]) / Number(m[2]);
};

/** A readable codec id: the container's tag (avc1, vp09, mp4a) or else ffmpeg's name (vp9). */
const codecOf = (s: ProbeStream | undefined) => {
  if (!s) return null;
  const tag = s.codec_tag_string ?? '';
  return /^[a-z0-9 ]{4}$/i.test(tag) && !/^0+$/.test(tag) ? tag.trim() : (s.codec_name ?? null);
};

const safe = (s: ProbeStream | undefined) =>
  !s ||
  BROWSER_SAFE_CODECS.test(s.codec_tag_string ?? '') ||
  BROWSER_SAFE_CODECS.test(s.codec_name ?? '');

function rotationOf(v: ProbeStream): 0 | 90 | 180 | 270 {
  // The display matrix rotation is counter-clockwise; `rotate` tags are clockwise.
  const side = v.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation;
  const deg = side !== undefined ? -side : Number(v.tags?.rotate ?? 0);
  const r = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  return r as 0 | 90 | 180 | 270;
}

export function mediaInfoFromProbe(
  p: Probe,
): MediaInfo & { width: number | null; height: number | null } {
  const streams = p.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  if (!video && !audio) throw new RenderError('corrupt', { reason: 'no audio or video track' });
  const seconds =
    Number(p.format?.duration) || Number(video?.duration) || Number(audio?.duration) || 0;
  const durationMs = Math.round(seconds * 1000);
  if (!(durationMs > 0)) throw new RenderError('corrupt', { reason: 'no duration' });

  let fpsNum: number | null = null;
  let fpsDen: number | null = null;
  let frameCount: number | null = null;
  let vfr = false;
  let width: number | null = null;
  let height: number | null = null;
  let rotation: 0 | 90 | 180 | 270 = 0;
  if (video) {
    const r = ratio(video.r_frame_rate);
    const avg = ratio(video.avg_frame_rate);
    const rate = snapFps(r || avg);
    fpsNum = rate.num;
    fpsDen = rate.den;
    if (r && avg && Math.abs(avg - r) / r > 0.005) vfr = true;
    const n = Number(video.nb_frames);
    frameCount = n > 0 ? n : Math.round((durationMs / 1000) * (fpsNum / fpsDen));
    rotation = rotationOf(video);
    const swap = rotation === 90 || rotation === 270;
    width = (swap ? video.height : video.width) ?? null;
    height = (swap ? video.width : video.height) ?? null;
  }
  // Timecode lives on a tmcd data track (MOV/MP4), the video stream, or the container.
  const tc =
    streams.map((s) => s.tags?.timecode).find((x) => !!x) ?? p.format?.tags?.timecode ?? null;
  const startTimecode =
    tc && /^\d{2}:\d{2}:\d{2}[:;.]\d{2,3}$/.test(tc) ? tc.replace('.', ';') : null;
  return {
    durationMs,
    hasVideo: !!video,
    hasAudio: !!audio,
    fpsNum,
    fpsDen,
    frameCount,
    dropFrame:
      !!startTimecode &&
      startTimecode.includes(';') &&
      !!fpsNum &&
      supportsDropFrame(fpsNum, fpsDen!),
    startTimecode,
    vfr,
    videoCodec: codecOf(video),
    audioCodec: codecOf(audio),
    rotation,
    producedBy: 'server',
    width,
    height,
  };
}

// ----- Renderer -----

const sec = (ms: number) => (ms / 1000).toFixed(3);
const pipeProgress = ['-progress', 'pipe:1', '-stats_period', '0.5'];

export async function renderMedia(
  src: string,
  _format: Format,
  ff: FfmpegPaths,
  outDir: string,
  progress: Progress,
): Promise<RenderOutput> {
  const probeOut = await run(ff.ffprobe, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_streams',
    '-show_format',
    src,
  ]);
  let probe: Probe;
  try {
    probe = JSON.parse(probeOut) as Probe;
  } catch {
    throw new RenderError('corrupt', { reason: 'unreadable probe output' });
  }
  const streams = probe.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const { width, height, ...media } = mediaInfoFromProbe(probe);
  progress(0.05, 'metadata');

  const m = path.join(outDir, 'm');
  await mkdir(m, { recursive: true });
  const files: OutFile[] = [];
  const base = ['-hide_banner', '-nostdin', '-v', 'error', '-y'];

  if (video && width && height) {
    // Poster.
    const posterPng = path.join(outDir, 'poster.png');
    await run(ff.ffmpeg, [
      ...base,
      ...pipeProgress,
      '-ss',
      sec(posterTimeMs(media.durationMs)),
      '-i',
      src,
      '-map',
      `0:${video.index}`,
      '-frames:v',
      '1',
      '-vf',
      `scale='min(${POSTER_MAX_W},iw)':-2`,
      posterPng,
    ]);
    const poster = await sharp(posterPng).webp({ quality: 82 }).toFile(path.join(m, 'poster.webp'));
    await rm(posterPng, { force: true });
    files.push({
      kind: 'poster',
      page: 0,
      path: 'm/poster.webp',
      mime: 'image/webp',
      width: poster.width,
      height: poster.height,
    });
    progress(0.1, 'poster');

    // Scrub thumbnails: frames at the middle of each interval, then 10 × 10 sheets.
    const plan = spritePlan(media.durationMs);
    const tileW = SPRITE.tileW;
    const tileH = spriteTileH(width, height);
    const frames = path.join(outDir, 'frames');
    await mkdir(frames);
    await run(
      ff.ffmpeg,
      [
        ...base,
        ...pipeProgress,
        '-ss',
        sec(plan.intervalMs / 2),
        '-i',
        src,
        '-map',
        `0:${video.index}`,
        '-vf',
        `fps=${(1000 / plan.intervalMs).toFixed(6)},scale=${tileW}:${tileH}`,
        '-frames:v',
        String(plan.count),
        path.join(frames, 'f%05d.png'),
      ],
      {
        durationMs: media.durationMs,
        onProgress: (f) => progress(0.1 + f * 0.25, 'sprites'),
      },
    );
    const got = (await readdir(frames)).filter((f) => f.endsWith('.png')).sort();
    if (!got.length) throw new RenderError('corrupt', { reason: 'no frames decoded' });
    // Decoders may stop a frame or two early: repeat the last thumbnail to fill the plan.
    const pick = (i: number) => path.join(frames, got[Math.min(i, got.length - 1)]!);
    const perSheet = SPRITE.cols * SPRITE.rows;
    for (let s = 0; s < plan.sheets; s++) {
      const first = s * perSheet;
      const count = Math.min(perSheet, plan.count - first);
      const rows = Math.ceil(count / SPRITE.cols);
      const cols = Math.min(SPRITE.cols, count);
      const tiles = [];
      for (let k = 0; k < count; k++)
        tiles.push({
          input: pick(first + k),
          left: (k % SPRITE.cols) * tileW,
          top: Math.floor(k / SPRITE.cols) * tileH,
        });
      const file = `m/sprite-${s}.webp`;
      const out = await sharp({
        create: {
          width: cols * tileW,
          height: rows * tileH,
          channels: 3,
          background: { r: 0, g: 0, b: 0 },
        },
      })
        .composite(tiles)
        .webp({ quality: 70 })
        .toFile(path.join(outDir, file));
      files.push({
        kind: 'sprite',
        page: s,
        path: file,
        mime: 'image/webp',
        width: out.width,
        height: out.height,
        meta: { cols, rows, count, tileW, tileH, first, intervalMs: plan.intervalMs },
      });
    }
    await rm(frames, { recursive: true, force: true });
  }
  progress(0.4, 'sprites');

  if (audio) {
    const bps = peaksBucketsPerSecond(media.durationMs);
    const channels = Math.min(2, Math.max(1, audio.channels ?? 2));
    const peaks = await decodePeaks(
      ff.ffmpeg,
      src,
      audio.index,
      channels,
      bps,
      (f) => progress(0.4 + f * 0.1, 'waveform'),
      media.durationMs,
    );
    await writeFile(
      path.join(m, 'peaks.json'),
      JSON.stringify({ bucketsPerSecond: bps, channels: peaks }),
    );
    files.push({ kind: 'peaks', page: 0, path: 'm/peaks.json', mime: 'application/json' });
  }
  progress(0.5, 'waveform');

  if (ff.alwaysProxy || !safe(video) || !safe(audio)) {
    const args = [...base, ...pipeProgress, '-i', src];
    if (video) {
      args.push(
        '-map',
        `0:${video.index}`,
        '-c:v',
        'libvpx-vp9',
        '-b:v',
        '0',
        '-crf',
        '33',
        '-deadline',
        'good',
        '-cpu-used',
        '4',
        '-row-mt',
        '1',
        '-pix_fmt',
        'yuv420p',
        // At most 1080 on the short side, even dimensions.
        '-vf',
        "scale='if(gte(iw,ih),-2,min(1080,iw))':'if(gte(iw,ih),min(1080,ih),-2)'",
      );
    }
    if (audio) args.push('-map', `0:${audio.index}`, '-c:a', 'libopus', '-b:a', '128k');
    args.push('-f', 'webm', path.join(m, 'proxy.webm'));
    await run(ff.ffmpeg, args, {
      durationMs: media.durationMs,
      onProgress: (f) => progress(0.5 + f * 0.5, 'proxy'),
    });
    files.push({ kind: 'proxy', page: 0, path: 'm/proxy.webm', mime: 'video/webm' });
  }
  progress(1, 'done');

  const warnings: RenderOutput['meta']['warnings'] = [];
  if (media.vfr) warnings.push({ code: 'variable_frame_rate', detail: {} });
  return {
    meta: {
      pageCount: video ? 1 : 0,
      width,
      height,
      colorMode: null,
      iccProfileName: null,
      dpi: null,
      bitDepth: null,
      pageSizes: video && width && height ? [{ w: width, h: height }] : [],
      warnings,
      media,
    },
    files,
  };
}

/**
 * Decode audio to float samples at bucketsPerSecond × 160 Hz and reduce them to min/max pairs
 * as they stream in (an hour of audio never sits in memory). Same scaling as peaksFromSamples.
 */
async function decodePeaks(
  ffmpeg: string,
  src: string,
  stream: number,
  channels: number,
  bps: number,
  onProgress: (f: number) => void,
  durationMs: number,
): Promise<number[][]> {
  const rate = bps * SAMPLES_PER_BUCKET;
  const out: number[][] = Array.from({ length: channels }, () => []);
  const lo = new Array<number>(channels).fill(0);
  const hi = new Array<number>(channels).fill(0);
  let inBucket = 0;
  let frames = 0;
  let carry = Buffer.alloc(0);
  const frameBytes = 4 * channels;
  const flush = () => {
    for (let c = 0; c < channels; c++) {
      out[c]!.push(
        Math.max(-127, Math.round(lo[c]! * 127)),
        Math.min(127, Math.round(hi[c]! * 127)),
      );
      lo[c] = 0;
      hi[c] = 0;
    }
    inBucket = 0;
  };
  await run(
    ffmpeg,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-i',
      src,
      '-map',
      `0:${stream}`,
      '-ac',
      String(channels),
      '-ar',
      String(rate),
      '-f',
      'f32le',
      'pipe:1',
    ],
    {
      onData: (chunk) => {
        const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        const n = Math.floor(buf.length / frameBytes);
        for (let i = 0; i < n; i++) {
          for (let c = 0; c < channels; c++) {
            const v = buf.readFloatLE(i * frameBytes + c * 4);
            if (v < lo[c]!) lo[c] = v;
            if (v > hi[c]!) hi[c] = v;
          }
          if (++inBucket === SAMPLES_PER_BUCKET) flush();
        }
        frames += n;
        carry = Buffer.from(buf.subarray(n * frameBytes));
        onProgress(Math.min(1, frames / rate / (durationMs / 1000)));
      },
    },
  );
  if (inBucket > 0) flush();
  if (!out[0]!.length) throw new RenderError('corrupt', { reason: 'no audio decoded' });
  return out;
}
