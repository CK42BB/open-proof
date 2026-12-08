// SPDX-License-Identifier: AGPL-3.0-only
// Checking and storing client-side media derivatives (ADR 0008). Everything is validated against
// the plans in shared/media.ts: image sizes from WebP headers (never decoded here: the API
// process doesn't parse untrusted images, ADR 0007), sprite counts against the duration, and
// peaks against the duration.
import {
  spritePlan,
  spriteTileH,
  SPRITE,
  validatePeaks,
  type MediaInfo,
  DerivativesInput,
} from '@opensuite/proof-shared';
import type { z } from 'zod';
import type { Ctx } from '../../context.js';
import type { ProofVersionsTable, RenditionsTable } from '../../db/schema.js';
import { badRequest } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import { publishToProof } from '../../realtime/publish.js';
import type { VersionAccess } from '../proofs/access.js';
import { kindFor, publishProof, renditionPrefix, versionDto } from '../proofs/service.js';
import { rendererFor, type Format } from '../render/sniff.js';
import { webhookEvents } from '../integrations/events.js';

export const FILE_NAME = /^(poster|sprite|peaks)(?:-\d{1,4})?\.(webp|jpg|json)$/;
export const IMAGE_TYPES = { webp: 'image/webp', jpg: 'image/jpeg' } as const;
export const MAX_BYTES = {
  poster: 3 * 1024 * 1024,
  sprite: 3 * 1024 * 1024,
  peaks: 16 * 1024 * 1024,
};

type Finished = Extract<z.output<typeof DerivativesInput>, { rev: string }>;

/** Only video and audio waiting for a browser, or one a previous browser couldn't play. */
export function acceptsDerivatives(v: ProofVersionsTable) {
  if (rendererFor(v.format as Format) !== 'media') return false;
  return (
    v.render_status === 'needs_client' ||
    (v.render_status === 'failed' && v.render_error_code === 'codec_unsupported_in_browser')
  );
}

/** Width and height from a JPEG's frame header (SOFn), or null. */
export function jpegSize(b: Buffer): { w: number; h: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

/** Image size from a WebP or JPEG header, matching the file's extension. */
export const imageSize = (name: string, b: Buffer) =>
  name.endsWith('.jpg') ? jpegSize(b) : webpSize(b);

/** Width and height from a WebP header (VP8, VP8L or VP8X), or null if it isn't one. */
export function webpSize(b: Buffer): { w: number; h: number } | null {
  if (
    b.length < 30 ||
    b.toString('latin1', 0, 4) !== 'RIFF' ||
    b.toString('latin1', 8, 12) !== 'WEBP'
  )
    return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = b.readUInt32LE(21);
    return { w: 1 + (bits & 0x3fff), h: 1 + ((bits >> 14) & 0x3fff) };
  }
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

async function readKey(ctx: Ctx, key: string, max: number) {
  const st = await ctx.storage.stat(key);
  if (!st) return null;
  if (st.size > max) throw badRequest('A preview file is too large');
  const chunks: Buffer[] = [];
  for await (const c of await ctx.storage.get(key)) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function finishDerivatives(
  ctx: Ctx,
  vc: VersionAccess,
  userId: string,
  input: Finished,
) {
  const v = vc.version;
  const m = input.media;
  if (!m.hasVideo && !m.hasAudio) throw badRequest('This file has no video or audio track');
  if (m.hasVideo && (!m.fpsNum || !m.fpsDen || !m.width || !m.height))
    throw badRequest('A video needs its frame rate and size');
  const prefix = renditionPrefix(v.proof_id, v.number, input.rev);
  const ext = input.imageFormat;
  const now = nowIso();
  const rows: RenditionsTable[] = [];
  const row = (
    kind: string,
    page: number,
    name: string,
    mime: string,
    extra: Partial<RenditionsTable>,
  ) =>
    rows.push({
      id: ulid(),
      version_id: v.id,
      kind,
      page,
      variant: 'default',
      storage_key: `${prefix}m/${name}`,
      width: null,
      height: null,
      bytes: 0,
      mime,
      produced_by: `client:${userId}`,
      meta_json: '{}',
      created_at: now,
      ...extra,
    });

  if (input.poster) {
    const name = `poster.${ext}`;
    const b = await readKey(ctx, `${prefix}m/${name}`, MAX_BYTES.poster);
    const size = b && imageSize(name, b);
    if (!size || size.w > 4096 || size.h > 4096) throw badRequest('The poster isn’t a valid image');
    row('poster', 0, name, IMAGE_TYPES[ext], {
      width: size.w,
      height: size.h,
      bytes: b!.length,
    });
  }

  if (input.spriteCount) {
    if (!m.hasVideo) throw badRequest('Audio has no scrub thumbnails');
    const plan = spritePlan(m.durationMs);
    if (input.spriteCount !== plan.sheets)
      throw badRequest(`Expected ${plan.sheets} sheet(s) of scrub thumbnails`);
    const tileH = spriteTileH(m.width!, m.height!);
    const perSheet = SPRITE.cols * SPRITE.rows;
    for (let i = 0; i < plan.sheets; i++) {
      const tiles = Math.min(perSheet, plan.count - i * perSheet);
      const cols = Math.min(SPRITE.cols, tiles);
      const rowsN = Math.ceil(tiles / SPRITE.cols);
      const name = `sprite-${i}.${ext}`;
      const b = await readKey(ctx, `${prefix}m/${name}`, MAX_BYTES.sprite);
      const size = b && imageSize(name, b);
      if (!size || size.w !== cols * SPRITE.tileW || size.h !== rowsN * tileH)
        throw badRequest(`Scrub thumbnail sheet ${i + 1} has the wrong size`);
      row('sprite', i, name, IMAGE_TYPES[ext], {
        width: size.w,
        height: size.h,
        bytes: b!.length,
        meta_json: JSON.stringify({
          cols,
          rows: rowsN,
          count: tiles,
          tileW: SPRITE.tileW,
          tileH,
          first: i * perSheet,
          intervalMs: plan.intervalMs,
        }),
      });
    }
  }

  if (input.peaks) {
    const b = await readKey(ctx, `${prefix}m/peaks.json`, MAX_BYTES.peaks);
    let parsed: unknown;
    try {
      parsed = b ? JSON.parse(b.toString('utf8')) : null;
    } catch {
      parsed = null;
    }
    if (!validatePeaks(parsed, m.durationMs))
      throw badRequest('The waveform doesn’t match the file');
    row('peaks', 0, 'peaks.json', 'application/json', { bytes: b!.length });
  }

  const media: MediaInfo = {
    durationMs: m.durationMs,
    hasVideo: m.hasVideo,
    hasAudio: m.hasAudio,
    fpsNum: m.hasVideo ? m.fpsNum : null,
    fpsDen: m.hasVideo ? m.fpsDen : null,
    frameCount: m.hasVideo
      ? (m.frameCount ?? Math.max(1, Math.round((m.durationMs * m.fpsNum!) / (1000 * m.fpsDen!))))
      : null,
    dropFrame: m.hasVideo && m.dropFrame,
    startTimecode: m.hasVideo ? m.startTimecode : null,
    vfr: m.hasVideo && m.vfr,
    videoCodec: m.videoCodec,
    audioCodec: m.audioCodec,
    rotation: m.rotation,
    producedBy: `client:${userId}`,
  };
  const previousRev = v.render_rev;
  await ctx.db.transaction().execute(async (trx) => {
    await trx.deleteFrom('renditions').where('version_id', '=', v.id).execute();
    if (rows.length) await trx.insertInto('renditions').values(rows).execute();
    await trx
      .updateTable('proof_versions')
      .set({
        render_status: 'ready',
        render_error_code: null,
        render_error_detail: null,
        render_warnings: JSON.stringify(
          media.vfr ? [{ code: 'variable_frame_rate', detail: {} }] : [],
        ),
        render_rev: input.rev,
        page_count: m.hasVideo ? 1 : 0,
        width: m.hasVideo ? m.width : null,
        height: m.hasVideo ? m.height : null,
        page_sizes_json: JSON.stringify(m.hasVideo ? [{ w: m.width, h: m.height }] : []),
        media_json: JSON.stringify(media),
      })
      .where('id', '=', v.id)
      .execute();
    if (vc.proof.current_version_id === v.id)
      await trx
        .updateTable('proofs')
        .set({ kind: kindFor(v.format, media), updated_at: now })
        .where('id', '=', v.proof_id)
        .execute();
  });
  if (previousRev && previousRev !== input.rev)
    await ctx.storage
      .deletePrefix(renditionPrefix(v.proof_id, v.number, previousRev))
      .catch(() => {});
  await ctx.renders.ready(v.id, vc.proof);
}

/** This browser can't decode the file: say which codec, so the UI can name the fix. */
export async function markUnplayable(ctx: Ctx, vc: VersionAccess, codec: string, ua: string) {
  const browser = /Firefox\//.test(ua)
    ? 'Firefox'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'this browser';
  await ctx.db
    .updateTable('proof_versions')
    .set({
      render_status: 'failed',
      render_error_code: 'codec_unsupported_in_browser',
      render_error_detail: JSON.stringify({ codec, browser }),
    })
    .where('id', '=', vc.version.id)
    .execute();
  const version = await versionDto(ctx, vc.version.id);
  await publishToProof(ctx, vc.proof, 'render.failed', { version });
  await webhookEvents.versionEvent(ctx, 'render.failed', vc.version.id);
  await publishProof(ctx, vc.proof.id, 'proof.updated');
}
