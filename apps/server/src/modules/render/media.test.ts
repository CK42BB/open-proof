// SPDX-License-Identifier: AGPL-3.0-only
// The optional ffmpeg path (ADR 0008), run the way production runs it: in an isolated worker.
// Skipped when ffmpeg isn't installed; CI installs it for these tests only (never in the image).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spritePlan, validatePeaks } from '@opensuite/proof-shared';
import { mediaInfoFromProbe } from './renderers/media.js';
import { runIsolated } from './runner.js';
import { classify } from './sniff.js';
import { RenderError } from './types.js';

const which = (bin: string) => {
  try {
    return execFileSync('which', [bin]).toString().trim() || null;
  } catch {
    return null;
  }
};
const ffmpeg = which('ffmpeg');
const ffprobe = which('ffprobe');
const has = !!ffmpeg && !!ffprobe;
const encoders = has ? execFileSync(ffmpeg!, ['-hide_banner', '-encoders']).toString() : '';
const canProxy = /libvpx-vp9/.test(encoders) && /libopus/.test(encoders);

const root = mkdtempSync(path.join(tmpdir(), 'oproof-media-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function make(name: string, args: string[]) {
  const out = path.join(root, name);
  execFileSync(ffmpeg!, ['-hide_banner', '-v', 'error', '-y', ...args, out]);
  return out;
}

async function render(src: string, opts: { alwaysProxy?: boolean; ffmpeg?: string } = {}) {
  const dir = path.join(root, `job${++n}`);
  mkdirSync(dir);
  const c = classify(readFileSync(src).subarray(0, 4096), path.basename(src));
  if (!c.ok) throw new RenderError(c.code);
  expect(c.renderer).toBe('media');
  const out = await runIsolated(
    {
      renderer: c.renderer,
      format: c.format,
      src,
      outDir: dir,
      limits: { maxInputMp: 268, maxPdfPages: 500 },
      ffmpeg: {
        ffmpeg: opts.ffmpeg ?? ffmpeg!,
        ffprobe: ffprobe!,
        alwaysProxy: opts.alwaysProxy ?? false,
      },
    },
    { timeoutS: 120, memoryMb: 1024 },
    () => {},
  );
  return { out, dir };
}

const lavfi = (spec: string) => ['-f', 'lavfi', '-i', spec];

describe.skipIf(!has)('media renderer (ffmpeg)', () => {
  let dropFrame: string;
  let webm: string;
  let audio: string;
  beforeAll(() => {
    // 29.97 fps with drop-frame timecode, in a codec browsers can't play (needs a proxy). It's
    // encoded on purpose, at test time, by the test machine's ffmpeg, to exercise the proxy path;
    // nothing encoded here is committed or shipped.
    dropFrame = make('df.mov', [
      ...lavfi('testsrc2=size=640x360:rate=30000/1001:duration=3'),
      ...lavfi('sine=frequency=440:duration=3'),
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      '-timecode',
      '00:00:00;00',
      '-shortest',
    ]);
    if (canProxy)
      webm = make('clip.webm', [
        ...lavfi('testsrc2=size=320x240:rate=25:duration=2'),
        ...lavfi('sine=frequency=220:duration=2'),
        '-c:v',
        'libvpx-vp9',
        '-deadline',
        'realtime',
        '-c:a',
        'libopus',
        '-shortest',
      ]);
    audio = make('tone.m4a', [
      ...lavfi('sine=frequency=330:duration=2'),
      '-ac',
      '2',
      '-c:a',
      'aac',
    ]);
  });

  it('reads rate, drop-frame timecode and codecs, and makes every derivative', async () => {
    const { out, dir } = await render(dropFrame);
    const m = out.meta.media!;
    expect(m).toMatchObject({
      hasVideo: true,
      hasAudio: true,
      fpsNum: 30000,
      fpsDen: 1001,
      dropFrame: true,
      startTimecode: '00:00:00;00',
      vfr: false,
      videoCodec: 'mp4v',
      audioCodec: 'mp4a',
      rotation: 0,
      producedBy: 'server',
    });
    expect(Math.abs(m.durationMs - 3000)).toBeLessThan(60);
    expect(m.frameCount).toBe(89);
    expect(out.meta).toMatchObject({ pageCount: 1, width: 640, height: 360 });
    expect(out.meta.pageSizes).toEqual([{ w: 640, h: 360 }]);

    const kinds = out.files.map((f) => f.kind).sort();
    expect(kinds).toEqual(
      canProxy ? ['peaks', 'poster', 'proxy', 'sprite'] : ['peaks', 'poster', 'sprite'],
    );
    const poster = out.files.find((f) => f.kind === 'poster')!;
    expect(poster).toMatchObject({ path: 'm/poster.webp', width: 640, height: 360 });

    const plan = spritePlan(m.durationMs);
    const sprites = out.files.filter((f) => f.kind === 'sprite');
    expect(sprites).toHaveLength(plan.sheets);
    expect(sprites[0]).toMatchObject({
      path: 'm/sprite-0.webp',
      meta: { count: plan.count, first: 0, tileW: 160, tileH: 90, cols: plan.count, rows: 1 },
    });
    const sheet = await sharp(path.join(dir, sprites[0]!.path)).metadata();
    expect([sheet.width, sheet.height]).toEqual([160 * plan.count, 90]);

    const peaks = JSON.parse(readFileSync(path.join(dir, 'm/peaks.json'), 'utf8'));
    expect(validatePeaks(peaks, m.durationMs)).not.toBeNull();
    expect(peaks.channels).toHaveLength(1);
    // A 440 Hz sine at ffmpeg's default amplitude (1/8) peaks near ±16.
    expect(Math.max(...peaks.channels[0])).toBeGreaterThan(10);

    if (canProxy) {
      const probe = execFileSync(ffprobe!, [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_streams',
        path.join(dir, 'm/proxy.webm'),
      ]).toString();
      const codecs = (JSON.parse(probe).streams as Array<{ codec_name: string }>).map(
        (s) => s.codec_name,
      );
      expect(codecs.sort()).toEqual(['opus', 'vp9']);
    }
  }, 120_000);

  it.skipIf(!canProxy)(
    'skips the proxy for codecs browsers play',
    async () => {
      const { out } = await render(webm);
      expect(out.meta.media).toMatchObject({ fpsNum: 25, fpsDen: 1, dropFrame: false });
      expect(out.files.map((f) => f.kind)).not.toContain('proxy');
      const always = await render(webm, { alwaysProxy: true });
      expect(always.out.files.map((f) => f.kind)).toContain('proxy');
    },
    120_000,
  );

  it('makes a waveform for audio, with no poster or thumbnails', async () => {
    const { out, dir } = await render(audio);
    expect(out.meta.media).toMatchObject({ hasVideo: false, hasAudio: true, fpsNum: null });
    expect(out.meta.pageCount).toBe(0);
    expect(out.meta.pageSizes).toEqual([]);
    expect(out.files.map((f) => f.kind)).toEqual(['peaks']);
    const peaks = JSON.parse(readFileSync(path.join(dir, 'm/peaks.json'), 'utf8'));
    expect(peaks.channels).toHaveLength(2);
    expect(validatePeaks(peaks, out.meta.media!.durationMs)).not.toBeNull();
  });

  it('says ffmpeg is missing when the configured path is wrong', async () => {
    await expect(render(audio, { ffmpeg: path.join(root, 'no-ffmpeg') })).rejects.toMatchObject({
      code: 'needs_ffmpeg',
    });
  });

  it('reports files ffmpeg can’t read', async () => {
    const junk = path.join(root, 'junk.mp4');
    const { writeFileSync } = await import('node:fs');
    // A valid ftyp box followed by garbage.
    writeFileSync(
      junk,
      Buffer.concat([
        Buffer.from([0, 0, 0, 0x18]),
        Buffer.from('ftypisom'),
        Buffer.alloc(12),
        Buffer.alloc(2000, 7),
      ]),
    );
    await expect(render(junk)).rejects.toMatchObject({ code: 'corrupt' });
  });
});

describe('ffprobe metadata', () => {
  it('detects variable frame rate, rotation and cover art', () => {
    const m = mediaInfoFromProbe({
      streams: [
        { index: 0, codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } },
        {
          index: 1,
          codec_type: 'video',
          codec_name: 'h264',
          codec_tag_string: 'avc1',
          width: 1920,
          height: 1080,
          r_frame_rate: '30/1',
          avg_frame_rate: '2410/100', // a phone clip: nominal 30, actually 24.1
          side_data_list: [{ rotation: -90 }],
        },
        { index: 2, codec_type: 'audio', codec_name: 'aac', codec_tag_string: '[0][0][0][0]' },
      ],
      format: { duration: '10.0' },
    });
    expect(m).toMatchObject({
      vfr: true,
      rotation: 90,
      width: 1080,
      height: 1920,
      fpsNum: 30,
      fpsDen: 1,
      frameCount: 300,
      videoCodec: 'avc1',
      audioCodec: 'aac',
      dropFrame: false,
    });
    expect(() => mediaInfoFromProbe({ streams: [], format: {} })).toThrow(RenderError);
    expect(() =>
      mediaInfoFromProbe({ streams: [{ index: 0, codec_type: 'audio' }], format: {} }),
    ).toThrow(RenderError);
  });
});
