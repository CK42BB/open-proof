// SPDX-License-Identifier: AGPL-3.0-only
// Resumable uploads over the tus 1.0.0 protocol (https://tus.io/protocols/resumable-upload),
// core plus the creation and termination extensions (PRD U-2). Implemented in-house so uploads
// share the API's session auth, CSRF check, permissions and rate limits, and so the SHA-256 is
// computed while bytes stream in (U-4). Bytes stay in <data>/uploads until finalized.
import { createHash, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { canEditProjectContent, UploadMetadata, type UploadStatus } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type { UploadsTable } from '../../db/schema.js';
import { json } from '../../db/index.js';
import {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  notFound,
  tooLarge,
} from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { formatZodError, requireTokenScope, route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { folderIn, projectFor } from '../projects/service.js';
import { proofFor } from '../proofs/service.js';
import { SUPPORTED_EXTENSIONS, isSupportedExtension } from '../render/sniff.js';
import { finalizeUpload } from './finalize.js';

export const TUS_VERSION = '1.0.0';
const OFFSET_TYPE = 'application/offset+octet-stream';

/** Incremental SHA-256 per upload, valid while chunks arrive in order in this process. */
const hashes = new Map<string, { hash: Hash; offset: number }>();

export const uploadFile = (ctx: Ctx, id: string) => path.join(ctx.config.uploadsDir, id);

function parseMetadata(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (header ?? '').split(',')) {
    const [k, v] = pair.trim().split(' ');
    if (!k) continue;
    out[k] = v ? Buffer.from(v, 'base64').toString('utf8') : '';
  }
  return out;
}

export function toUploadStatus(r: UploadsTable): UploadStatus {
  const result = json<Partial<UploadStatus>>(r.result_json, {});
  return {
    id: r.id,
    filename: r.filename,
    length: Number(r.length),
    offset: Number(r.offset),
    status: r.status as UploadStatus['status'],
    proofId: result.proofId ?? r.proof_id ?? null,
    versionId: result.versionId ?? null,
    versionNumber: result.versionNumber ?? null,
    duplicateOf: result.duplicateOf ?? null,
    error: result.error ?? null,
  };
}

async function ownUpload(ctx: Ctx, userId: string, id: string) {
  const row = await ctx.db
    .selectFrom('uploads')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row || row.user_id !== userId) throw notFound('Upload');
  return row;
}

export function uploadRoutes(app: FastifyInstance, ctx: Ctx) {
  // tus PATCH bodies are raw bytes: hand the stream to the handler untouched (no body limit).
  app.addContentTypeParser(OFFSET_TYPE, (_req, payload, done) => done(null, payload));

  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/v1/uploads')) reply.header('Tus-Resumable', TUS_VERSION);
  });

  app.options('/uploads', async (_req, reply) =>
    reply
      .header('Tus-Version', TUS_VERSION)
      .header('Tus-Extension', 'creation,termination')
      .header('Tus-Max-Size', String(ctx.settings.get().maxUploadMb * 1024 * 1024))
      .code(204)
      .send(),
  );

  route(app, ctx, {
    method: 'POST',
    url: '/uploads',
    summary:
      'Start a resumable upload (tus creation). Upload-Metadata: filename, and projectId (new proof) or proofId (new version); optional folderId, note.',
    tags: ['uploads'],
    rateLimit: { max: 120, timeWindow: '1 minute' },
    handler: async ({ req, reply, user }) => {
      const length = Number(req.headers['upload-length']);
      if (!Number.isSafeInteger(length) || length < 0)
        throw badRequest('Upload-Length header is required (deferred length is not supported)');
      const parsed = UploadMetadata.safeParse(
        parseMetadata(req.headers['upload-metadata'] as string | undefined),
      );
      if (!parsed.success) throw badRequest(formatZodError(parsed.error));
      const meta = parsed.data;
      const maxMb = ctx.settings.get().maxUploadMb;
      if (length > maxMb * 1024 * 1024)
        throw tooLarge(
          `This file is larger than this server allows (${maxMb} MB). Ask your admin to raise the limit.`,
        );
      if (length === 0) throw badRequest('This file is empty.');
      if (!isSupportedExtension(meta.filename))
        throw new HttpError(
          415,
          'unsupported_format',
          `This file type can't be reviewed yet. Upload one of: ${SUPPORTED_EXTENSIONS.filter((e) => e !== 'jpeg' && e !== 'tif').join(', ')}.`,
        );

      let projectId: string;
      let proofId: string | null = null;
      if (meta.proofId) {
        const pc = await proofFor(ctx, user, meta.proofId);
        if (!canEditProjectContent(pc.actor, pc.access))
          throw forbidden('You can’t add versions to this proof');
        if (pc.proof.locked_at)
          throw new HttpError(
            423,
            'locked',
            'This proof was approved and locked. Ask a project manager to unlock it before adding a version.',
          );
        projectId = pc.proof.project_id;
        proofId = pc.proof.id;
      } else {
        const pc = await projectFor(ctx, user, meta.projectId!);
        if (!canEditProjectContent(pc.actor, pc.access))
          throw forbidden(
            pc.access.archived ? 'This project is archived' : 'You can’t upload to this project',
          );
        if (meta.folderId) await folderIn(ctx, pc.project.id, meta.folderId);
        projectId = pc.project.id;
      }

      const id = ulid();
      await mkdir(ctx.config.uploadsDir, { recursive: true });
      await writeFile(uploadFile(ctx, id), '', { flag: 'wx' });
      const now = nowIso();
      await ctx.db
        .insertInto('uploads')
        .values({
          id,
          user_id: user.id,
          project_id: projectId,
          folder_id: meta.folderId ?? null,
          proof_id: proofId,
          filename: meta.filename,
          note: meta.note ?? '',
          length,
          offset: 0,
          status: 'uploading',
          result_json: null,
          created_at: now,
          updated_at: now,
        })
        .execute();
      hashes.set(id, { hash: createHash('sha256'), offset: 0 });
      return reply
        .code(201)
        .header('Location', `/api/v1/uploads/${id}`)
        .header('Upload-Offset', '0')
        .send();
    },
  });

  ctx.routeDocs.push(
    {
      method: 'OPTIONS',
      url: '/api/v1/uploads',
      summary: 'tus capabilities (Tus-Version, Tus-Extension, Tus-Max-Size)',
      tags: ['uploads'],
      auth: 'none',
      scope: 'proofs:write',
    },
    {
      method: 'HEAD',
      url: '/api/v1/uploads/:id',
      summary: 'Current offset of one of your uploads (tus resume)',
      tags: ['uploads'],
      auth: 'user',
      scope: 'proofs:write',
    },
  );

  app.head('/uploads/:id', async (req, reply) => {
    if (!req.auth) return reply.code(401).send();
    requireTokenScope(req.auth, 'proofs:write');
    const row = await ctx.db
      .selectFrom('uploads')
      .selectAll()
      .where('id', '=', (req.params as { id: string }).id)
      .executeTakeFirst();
    if (!row || row.user_id !== req.auth.user.id) return reply.code(404).send();
    return reply
      .header('Upload-Offset', String(row.offset))
      .header('Upload-Length', String(row.length))
      .header('Cache-Control', 'no-store')
      .code(200)
      .send();
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/uploads/:id',
    summary:
      'Send bytes for a resumable upload (tus). Finishing the upload creates the proof or version.',
    tags: ['uploads'],
    handler: async ({ req, reply, params, user }) => {
      const row = await ownUpload(ctx, user.id, params.id!);
      if (req.headers['content-type'] !== OFFSET_TYPE)
        throw new HttpError(415, 'bad_content_type', `Content-Type must be ${OFFSET_TYPE}`);
      const offset = Number(req.headers['upload-offset']);
      if (row.status !== 'uploading') throw conflict('This upload is already finished');
      if (offset !== Number(row.offset))
        throw new HttpError(409, 'offset_mismatch', `Upload-Offset must be ${row.offset}`);

      const file = uploadFile(ctx, row.id);
      const length = Number(row.length);
      let state = hashes.get(row.id);
      if (state && state.offset !== offset) {
        hashes.delete(row.id);
        state = undefined;
      }
      let written = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          if (offset + written + chunk.length > length)
            return cb(tooLarge('More bytes than Upload-Length'));
          written += chunk.length;
          state?.hash.update(chunk);
          cb(null, chunk);
        },
      });
      let failed: unknown = null;
      try {
        await pipeline(
          req.body as Readable,
          meter,
          createWriteStream(file, { flags: 'r+', start: offset }),
        );
      } catch (err) {
        failed = err;
      }
      // What actually reached the disk decides the new offset (a dropped connection is normal).
      const size = (await stat(file)).size;
      const newOffset = Math.min(size, length);
      if (state) {
        if (newOffset === offset + written) state.offset = newOffset;
        else hashes.delete(row.id);
      }
      await ctx.db
        .updateTable('uploads')
        .set({ offset: newOffset, updated_at: nowIso() })
        .where('id', '=', row.id)
        .execute();
      if (failed instanceof HttpError) throw failed;
      if (failed) return reply.code(204).header('Upload-Offset', String(newOffset)).send();

      if (newOffset === length) {
        const sha256 =
          state && state.offset === length ? state.hash.digest('hex') : await hashFile(file);
        hashes.delete(row.id);
        const result = await finalizeUpload(ctx, user, { ...row, offset: newOffset }, file, sha256);
        if (result.error) {
          return reply
            .code(422)
            .header('Upload-Offset', String(newOffset))
            .send({ error: result.error.code, message: result.error.message });
        }
      }
      return reply.code(204).header('Upload-Offset', String(newOffset)).send();
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/uploads/:id',
    summary: 'Status of one of your uploads, including the proof and version it created',
    tags: ['uploads'],
    handler: async ({ params, user }): Promise<UploadStatus> =>
      toUploadStatus(await ownUpload(ctx, user.id, params.id!)),
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/uploads/:id',
    summary: 'Cancel an unfinished upload (tus termination)',
    tags: ['uploads'],
    handler: async ({ params, user }) => {
      const row = await ownUpload(ctx, user.id, params.id!);
      hashes.delete(row.id);
      await rm(uploadFile(ctx, row.id), { force: true });
      await ctx.db.deleteFrom('uploads').where('id', '=', row.id).execute();
    },
  });
}

export async function hashFile(file: string) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

/** Remove abandoned uploads after 24 h and finished upload records after 7 days (PRD §7). */
export async function cleanupUploads(ctx: Ctx) {
  const stale = new Date(Date.now() - 24 * 3600_000).toISOString();
  const old = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const rows = await ctx.db
    .selectFrom('uploads')
    .select(['id', 'status', 'updated_at'])
    .where((eb) =>
      eb.or([
        eb.and([eb('status', '=', 'uploading'), eb('updated_at', '<', stale)]),
        eb('updated_at', '<', old),
      ]),
    )
    .execute();
  for (const r of rows) {
    hashes.delete(r.id);
    await rm(uploadFile(ctx, r.id), { force: true });
    await ctx.db.deleteFrom('uploads').where('id', '=', r.id).execute();
  }
  return rows.length;
}
