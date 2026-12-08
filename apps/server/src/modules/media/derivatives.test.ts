// SPDX-License-Identifier: AGPL-3.0-only
// Client-side media derivatives over the public API (ADR 0008): a video or audio upload waits
// for a browser, the browser sends poster, scrub thumbnails, peaks and metadata, the server
// checks them against the plans, and time-anchored comments work on the result.
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanupAbandonedDerivatives } from '../../jobs/retention.js';
import {
  peaksBucketsPerSecond,
  spritePlan,
  spriteTileH,
  SPRITE,
  type Thread,
  type Version,
} from '@opensuite/proof-shared';
import {
  Client,
  invite,
  renders,
  setupOrg,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../../test/helpers.js';

let srv: TestServer;
let owner: Client;
let ana: { client: Client; me: { id: string } };
let projectId: string;

// Only the container's magic bytes matter: without ffmpeg the server never decodes media.
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(4096, 7)]);
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(4096, 3)]);

const webp = (w: number, h: number, fmt: 'webp' | 'jpg' = 'webp') => {
  const img = sharp({ create: { width: w, height: h, channels: 3, background: '#777' } });
  return (fmt === 'jpg' ? img.jpeg() : img.webp()).toBuffer();
};

const REV = () => {
  const a = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  return Array.from({ length: 26 }, () => a[Math.floor(Math.random() * 32)]).join('');
};

const put = (c: Client, versionId: string, rev: string, name: string, body: Buffer, type: string) =>
  c.req('PUT', `/versions/${versionId}/derivatives/${rev}/${name}`, body, { 'content-type': type });

function peaks(durationMs: number, channels = 2) {
  const bps = peaksBucketsPerSecond(durationMs);
  const n = Math.ceil((durationMs / 1000) * bps);
  return Buffer.from(
    JSON.stringify({
      bucketsPerSecond: bps,
      channels: Array.from({ length: channels }, () =>
        Array.from({ length: n * 2 }, (_, i) => (i % 2 ? 40 : -40)),
      ),
    }),
  );
}

const VIDEO = (durationMs: number) => ({
  durationMs,
  hasVideo: true,
  hasAudio: true,
  width: 1920,
  height: 1080,
  fpsNum: 30000,
  fpsDen: 1001,
  dropFrame: true,
  startTimecode: '00:00:00;00',
  videoCodec: 'vp09.00.10.08',
  audioCodec: 'opus',
});

async function upload(c: Client, meta: Parameters<typeof tusUpload>[1], bytes: Buffer) {
  const r = await tusUpload(c, meta, bytes);
  expect(r.status?.status).toBe('done');
  await renders(srv);
  return r.status!;
}

/** Everything a browser sends for a video of `durationMs`. */
async function derive(
  c: Client,
  versionId: string,
  durationMs: number,
  fmt: 'webp' | 'jpg' = 'webp',
) {
  const type = fmt === 'jpg' ? 'image/jpeg' : 'image/webp';
  const rev = REV();
  expect(
    (await put(c, versionId, rev, `poster.${fmt}`, await webp(1920, 1080, fmt), type)).status,
  ).toBe(204);
  const plan = spritePlan(durationMs);
  const tileH = spriteTileH(1920, 1080);
  for (let i = 0; i < plan.sheets; i++) {
    const tiles = Math.min(100, plan.count - i * 100);
    const sheet = await webp(
      Math.min(10, tiles) * SPRITE.tileW,
      Math.ceil(tiles / 10) * tileH,
      fmt,
    );
    expect((await put(c, versionId, rev, `sprite-${i}.${fmt}`, sheet, type)).status).toBe(204);
  }
  expect(
    (await put(c, versionId, rev, 'peaks.json', peaks(durationMs), 'application/json')).status,
  ).toBe(204);
  return c.post(`/versions/${versionId}/derivatives`, {
    rev,
    media: VIDEO(durationMs),
    poster: true,
    imageFormat: fmt,
    spriteCount: plan.sheets,
    peaks: true,
  });
}

beforeAll(async () => {
  srv = await startTestServer({ RENDER_CONCURRENCY: '2' });
  owner = await setupOrg(srv);
  ana = await invite(owner, srv, 'ana');
  projectId = (await ana.client.post('/projects', { name: 'Harbour film' })).body.id;
}, 60_000);

afterAll(async () => {
  await srv?.close();
});

describe('video without server decoders', () => {
  let proofId: string;
  let v1: string;
  let thread: Thread;

  it('waits for a browser and plays the original inline, with ranges', async () => {
    const up = await upload(ana.client, { filename: 'harbour.webm', projectId }, WEBM);
    proofId = up.proofId!;
    v1 = up.versionId!;
    const v = (await ana.client.get(`/versions/${v1}`)).body as Version;
    expect(v.renderStatus).toBe('needs_client');
    expect(v.viewer).toBe('video');
    expect(v.playUrl).toBe(`/api/v1/versions/${v1}/play`);
    expect((await ana.client.get(`/proofs/${proofId}`)).body.kind).toBe('video');
    const r = await ana.client.req('GET', v.playUrl!, undefined, { range: 'bytes=0-99' });
    expect(r.status).toBe(206);
    expect(r.raw.headers['content-type']).toBe('video/webm');
    expect(r.raw.headers['content-disposition']).toBe('inline');
    expect(r.raw.headers['content-range']).toBe(`bytes 0-99/${WEBM.length}`);
  });

  it('refuses people outside the project, wrong types, names and sizes', async () => {
    const otto = await invite(owner, srv, 'otto');
    const rev = REV();
    const img = await webp(1920, 1080);
    expect((await put(otto.client, v1, rev, 'poster.webp', img, 'image/webp')).status).toBe(404);
    expect((await put(ana.client, v1, rev, 'poster.webp', img, 'application/json')).status).toBe(
      415,
    );
    expect((await put(ana.client, v1, rev, 'evil.html', img, 'image/webp')).status).toBe(404);
    expect((await put(ana.client, v1, 'not-a-rev', 'poster.webp', img, 'image/webp')).status).toBe(
      404,
    );
    // A sprite sheet of the wrong size is refused when finishing.
    await put(ana.client, v1, rev, 'sprite-0.webp', await webp(100, 100), 'image/webp');
    const r = await ana.client.post(`/versions/${v1}/derivatives`, {
      rev,
      media: VIDEO(60_100),
      poster: false,
      spriteCount: 1,
      peaks: false,
    });
    expect(r.status).toBe(400);
    // Bad peaks too.
    await put(ana.client, v1, rev, 'peaks.json', peaks(5_000), 'application/json');
    const p = await ana.client.post(`/versions/${v1}/derivatives`, {
      rev,
      media: VIDEO(60_100),
      poster: false,
      spriteCount: 0,
      peaks: true,
    });
    expect(p.status).toBe(400);
  });

  it('accepts a full set and becomes ready', async () => {
    // An attempt that never finished (a closed tab) leaves files behind; cleanup removes them.
    const abandoned = REV();
    expect(
      (await put(ana.client, v1, abandoned, 'poster.webp', await webp(16, 16), 'image/webp'))
        .status,
    ).toBe(204);
    const r = await derive(ana.client, v1, 60_100);
    expect(r.status).toBe(200);
    const v = r.body as Version;
    expect(v.renderStatus).toBe('ready');
    expect(v.media).toMatchObject({
      fpsNum: 30000,
      fpsDen: 1001,
      dropFrame: true,
      frameCount: 1801,
      producedBy: `client:${ana.me.id}`,
    });
    expect(v.pages).toHaveLength(1);
    expect(v.pages[0]!.thumb).toBe(v.mediaAssets!.poster);
    expect(v.mediaAssets!.sprites).toHaveLength(1);
    expect(v.mediaAssets!.sprites[0]).toMatchObject({ cols: 10, rows: 7, count: 61, tileH: 90 });
    expect(v.mediaAssets!.spriteIntervalMs).toBeCloseTo(60_100 / 61);
    const peaksRes = await ana.client.get(v.mediaAssets!.peaks!);
    expect(peaksRes.status).toBe(200);
    const poster = await ana.client.req('GET', v.mediaAssets!.poster!, undefined, {
      range: 'bytes=0-11',
    });
    expect(poster.status).toBe(206);
    // Finished versions take no more derivatives.
    expect(
      (await put(ana.client, v1, REV(), 'poster.webp', await webp(16, 16), 'image/webp')).status,
    ).toBe(409);
    const keys = async () => {
      const out: string[] = [];
      for await (const k of srv.ctx.storage.list(`proofs/${proofId}/`)) out.push(k);
      return out;
    };
    expect((await keys()).some((k) => k.includes(`/${abandoned}/`))).toBe(true);
    // Earlier tests in this file also left unfinished attempts; only the finished one stays.
    expect(await cleanupAbandonedDerivatives(srv.ctx)).toBeGreaterThanOrEqual(1);
    const revs = new Set((await keys()).map((k) => /\/r\/([^/]+)\//.exec(k)?.[1]).filter(Boolean));
    expect([...revs]).toEqual([/\/r\/([^/]+)\//.exec(v.mediaAssets!.poster!)![1]]);
    expect((await ana.client.get(v.mediaAssets!.peaks!)).status).toBe(200);
  });

  it('anchors comments to frames and checks them', async () => {
    const ok = await ana.client.post(`/versions/${v1}/threads`, {
      frames: { start: 1799, end: 1799 },
      at: { x: 0.5, y: 0.5 },
      body: 'The logo flashes on this frame',
    });
    expect(ok.status).toBe(200);
    thread = ok.body;
    expect(thread.frames).toEqual({ start: 1799, end: 1799 });
    const range = await ana.client.post(`/versions/${v1}/threads`, {
      frames: { start: 10, end: 40 },
      body: 'Music too loud here',
    });
    expect(range.body.frames).toEqual({ start: 10, end: 40 });
    expect(
      (
        await ana.client.post(`/versions/${v1}/threads`, {
          frames: { start: 1801, end: 1801 },
          body: 'x',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await ana.client.post(`/versions/${v1}/threads`, {
          frames: { start: 9, end: 3 },
          body: 'x',
        })
      ).status,
    ).toBe(400);
  });

  it('carries frame comments to a shorter cut, clamped and flagged', async () => {
    const up = await upload(ana.client, { filename: 'harbour-v2.webm', proofId }, WEBM);
    expect((await derive(ana.client, up.versionId!, 30_000)).status).toBe(200);
    await renders(srv);
    const list = (await ana.client.get(`/versions/${up.versionId}/threads`)).body as {
      items: Thread[];
    };
    const carried = list.items.find((t) => t.rootId === thread.rootId)!;
    expect(carried.positionChanged).toBe(true);
    expect(carried.frames!.start).toBeLessThan(900);
  });

  it('records a codec this browser can’t play, and still takes previews from one that can', async () => {
    const up = await upload(ana.client, { filename: 'master.mov', projectId }, WEBM);
    const r = await ana.client.post(`/versions/${up.versionId}/derivatives`, {
      unplayable: { codec: 'apch' },
    });
    expect(r.body.renderStatus).toBe('failed');
    expect(r.body.renderError).toEqual({
      code: 'codec_unsupported_in_browser',
      detail: { codec: 'apch', browser: 'this browser' },
    });
    // That browser (Safari, say) sends JPEG previews.
    const ok = await derive(ana.client, up.versionId!, 4_000, 'jpg');
    expect(ok.body.renderStatus).toBe('ready');
    expect(ok.body.mediaAssets.poster).toMatch(/poster\.jpg$/);
    expect((await ana.client.get(ok.body.mediaAssets.poster)).raw.headers['content-type']).toBe(
      'image/jpeg',
    );
  });
});

describe('audio', () => {
  it('becomes ready with peaks and takes millisecond comments only', async () => {
    const up = await upload(ana.client, { filename: 'voiceover.mp3', projectId }, MP3);
    const v0 = (await ana.client.get(`/versions/${up.versionId}`)).body as Version;
    expect(v0.viewer).toBe('audio');
    const rev = REV();
    await put(ana.client, up.versionId!, rev, 'peaks.json', peaks(90_000, 1), 'application/json');
    const r = await ana.client.post(`/versions/${up.versionId}/derivatives`, {
      rev,
      media: {
        durationMs: 90_000,
        hasVideo: false,
        hasAudio: true,
        width: null,
        height: null,
        fpsNum: null,
        fpsDen: null,
        videoCodec: null,
        audioCodec: 'mp3',
      },
      poster: false,
      spriteCount: 0,
      peaks: true,
    });
    expect(r.status).toBe(200);
    expect(r.body.media.frameCount).toBeNull();
    expect(r.body.pages).toEqual([]);
    const t = await ana.client.post(`/versions/${up.versionId}/threads`, {
      ms: { start: 1000, end: 5000 },
      body: 'Breath noise',
    });
    expect(t.body.ms).toEqual({ start: 1000, end: 5000 });
    expect(
      (
        await ana.client.post(`/versions/${up.versionId}/threads`, {
          frames: { start: 1, end: 1 },
          body: 'x',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await ana.client.post(`/versions/${up.versionId}/threads`, {
          ms: { start: 95_000, end: 96_000 },
          body: 'x',
        })
      ).status,
    ).toBe(400);
  });

  it('refuses time anchors before a file is prepared', async () => {
    const up = await upload(ana.client, { filename: 'later.mp3', projectId }, MP3);
    const r = await ana.client.post(`/versions/${up.versionId}/threads`, {
      ms: { start: 0, end: 0 },
      body: 'x',
    });
    expect(r.status).toBe(409);
  });
});
