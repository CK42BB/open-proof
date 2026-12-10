// SPDX-License-Identifier: AGPL-3.0-only
// Proofs, versions, originals and renditions. Every file response is authorized per request,
// served with nosniff and a sandbox CSP, and originals always download as attachments.
import type { FastifyReply } from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  canDownloadSource,
  canEditProjectContent,
  seesInternal,
  UpdateProofInput,
  type Proof,
  type Version,
} from '@opensuite/proof-shared';
import { z } from 'zod';
import { indexProof } from '../search/service.js';
import type { Ctx } from '../../context.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../../lib/errors.js';
import { requireTokenScope, route, type AuthInfo } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { publishToProject } from '../../realtime/publish.js';
import { userPrincipal, type Principal } from '../../lib/principal.js';
import { audit } from '../admin/audit.js';
import { logLinkEvent } from '../sharing/service.js';
import { proofAccess, versionAccess } from './access.js';
import { folderIn, projectFor } from '../projects/service.js';
import {
  deleteProofFiles,
  deleteProofRows,
  proofDto,
  proofFor,
  publishProof,
  toProofs,
  toVersions,
  versionDto,
  versionFor,
} from './service.js';

/** Rendition paths a worker can produce; anything else is refused before touching storage. */
const RENDITION_PATH =
  /^[0-9A-Z]{26}\/(p\d{1,5}\/(preview\.webp|thumb\.webp|text\.json|image\.dzi|image_files\/\d{1,2}\/\d{1,5}_\d{1,5}\.webp)|m\/(poster\.(webp|jpg)|sprite-\d{1,4}\.(webp|jpg)|peaks\.json|proxy\.webm))$/;

const TYPES: Record<string, string> = {
  webp: 'image/webp',
  json: 'application/json',
  dzi: 'application/xml',
  webm: 'video/webm',
  jpg: 'image/jpeg',
};

/** Headers for user-derived content: never sniffed, never scripted, never framed. */
function contentHeaders(reply: FastifyReply) {
  reply
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
    .header('Cross-Origin-Resource-Policy', 'same-origin');
}

const ListProofsQuery = z.object({
  folderId: z.string().max(64).optional(),
});

export function proofRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/projects/:id/proofs',
    summary: 'Proofs in a project (all, or one folder with folderId; "root" for the top level)',
    tags: ['proofs'],
    query: ListProofsQuery,
    handler: async ({ params, query, user }): Promise<{ items: Proof[] }> => {
      const pc = await projectFor(ctx, user, params.id!);
      let q = ctx.db
        .selectFrom('proofs')
        .selectAll()
        .where('project_id', '=', pc.project.id)
        .orderBy('updated_at', 'desc')
        .orderBy('id', 'desc');
      if (query.folderId === 'root') q = q.where('folder_id', 'is', null);
      else if (query.folderId) q = q.where('folder_id', '=', query.folderId);
      return { items: await toProofs(ctx, await q.limit(5000).execute()) };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id',
    summary: 'One proof with its current version',
    tags: ['proofs'],
    guests: true,
    handler: async ({ params, principal }): Promise<Proof> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      return proofDto(ctx, pa.proof.id, seesInternal(pa.grant));
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/proofs/:id',
    summary: 'Rename, describe, move to a folder, set a due date or hand it to another owner',
    tags: ['proofs'],
    body: UpdateProofInput,
    handler: async ({ params, body, user }): Promise<Proof> => {
      const pc = await proofFor(ctx, user, params.id!);
      if (!canEditProjectContent(pc.actor, pc.access)) throw forbidden();
      const patch: Record<string, string | null> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.description !== undefined) patch.description = body.description;
      if (body.dueAt !== undefined) patch.due_at = body.dueAt;
      if (body.folderId !== undefined) {
        if (body.folderId) await folderIn(ctx, pc.proof.project_id, body.folderId);
        patch.folder_id = body.folderId;
      }
      if (body.ownerId !== undefined && body.ownerId !== pc.proof.owner_id) {
        // PRD O-4: the new owner is an active person (not a bot) who works in this project:
        // one of its members, or an org owner or admin (they manage every project).
        const next = await ctx.db
          .selectFrom('users')
          .leftJoin('project_members', (j) =>
            j
              .onRef('project_members.user_id', '=', 'users.id')
              .on('project_members.project_id', '=', pc.proof.project_id),
          )
          .select(['users.role', 'users.deactivated_at', 'project_members.role as member'])
          .where('users.id', '=', body.ownerId)
          .executeTakeFirst();
        const admin = next?.role === 'owner' || next?.role === 'admin';
        if (!next || next.deactivated_at || next.role === 'bot' || (!admin && !next.member))
          throw badRequest('Choose someone who works in this project');
        patch.owner_id = body.ownerId;
      }
      if (Object.keys(patch).length) {
        patch.updated_at = nowIso();
        await ctx.db.updateTable('proofs').set(patch).where('id', '=', pc.proof.id).execute();
        if (body.name !== undefined || body.description !== undefined)
          await indexProof(ctx.db, pc.proof.id);
        await publishProof(ctx, pc.proof.id, 'proof.updated');
      }
      return proofDto(ctx, pc.proof.id);
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/proofs/:id',
    summary: 'Delete a proof with all its versions and comments',
    tags: ['proofs'],
    handler: async ({ params, user, ip }) => {
      const pc = await proofFor(ctx, user, params.id!);
      if (!canEditProjectContent(pc.actor, pc.access)) throw forbidden();
      await deleteProofRows(ctx, [pc.proof.id]);
      await deleteProofFiles(ctx, pc.proof.id);
      await audit(ctx, {
        actorId: user.id,
        action: 'proof.delete',
        targetType: 'proof',
        targetId: pc.proof.id,
        metadata: { name: pc.proof.name, projectId: pc.proof.project_id },
        ip,
      });
      await publishToProject(ctx, pc.proof.project_id, 'proof.deleted', {
        proofId: pc.proof.id,
        projectId: pc.proof.project_id,
      });
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/versions',
    summary: 'The version stack, newest first',
    tags: ['proofs'],
    guests: true,
    handler: async ({ params, principal }): Promise<{ items: Version[] }> => {
      const pc = await proofAccess(ctx, principal, params.id!);
      const rows = await ctx.db
        .selectFrom('proof_versions')
        .selectAll()
        .where('proof_id', '=', pc.proof.id)
        .orderBy('number', 'desc')
        .execute();
      return { items: await toVersions(ctx, rows) };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/versions/:id',
    summary: 'One version, with page sizes and rendition URLs',
    tags: ['proofs'],
    guests: true,
    handler: async ({ params, principal }): Promise<Version> => {
      const vc = await versionAccess(ctx, principal, params.id!);
      return versionDto(ctx, vc.version.id);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/versions/:id/render',
    summary: 'Prepare a version again (after a failure, or to rebuild its previews)',
    tags: ['proofs'],
    rateLimit: { max: 30, timeWindow: '1 minute' },
    handler: async ({ params, user }): Promise<Version> => {
      const vc = await versionFor(ctx, user, params.id!);
      if (!canEditProjectContent(vc.actor, vc.access)) throw forbidden();
      if (['queued', 'processing'].includes(vc.version.render_status))
        throw conflict('This version is already being prepared');
      await ctx.db
        .updateTable('proof_versions')
        .set({ render_status: 'queued', render_error_code: null, render_error_detail: null })
        .where('id', '=', vc.version.id)
        .execute();
      await ctx.renders.enqueue(vc.version.id);
      ctx.renders.kick();
      const v = await versionDto(ctx, vc.version.id);
      await publishProof(ctx, vc.proof.id, 'proof.updated');
      return v;
    },
  });

  // Streaming routes don't use route() (no JSON body), so they're documented by hand.
  ctx.routeDocs.push(
    {
      method: 'GET',
      url: '/api/v1/versions/:id/source',
      summary: 'Download the original file (attachment; supports Range requests)',
      tags: ['proofs'],
      auth: 'user',
      guests: true,
      scope: 'proofs:read',
    },
    {
      method: 'GET',
      url: '/api/v1/versions/:id/play',
      summary:
        'Video and audio: the original, inline, for playback (Range requests). Needs view access only',
      tags: ['proofs'],
      auth: 'user',
      guests: true,
      scope: 'proofs:read',
    },
    {
      method: 'GET',
      url: '/api/v1/versions/:id/r/{path}',
      summary:
        'A rendition (preview, thumbnail, text layer, Deep Zoom descriptor or tile); URLs come from the version',
      tags: ['proofs'],
      auth: 'user',
      guests: true,
      scope: 'proofs:read',
    },
  );

  const callerOf = (req: {
    auth: { user: Parameters<typeof userPrincipal>[0] } | null;
    guest: Principal | null;
  }): Principal => {
    if (req.auth) {
      requireTokenScope(req.auth as AuthInfo, 'proofs:read');
      return userPrincipal(req.auth.user);
    }
    if (req.guest) return req.guest;
    throw new HttpError(401, 'unauthorized', 'Authentication required');
  };

  // Originals: attachment downloads, with byte ranges so pdf.js can stream large PDFs.
  // Guests download only when their invitation or link allows it (off by default, PRD S-6).
  // Files are authorized per request and cached immutable; a deep-zoom session loads hundreds
  // of tiles a minute, so these routes sit outside the general per-IP request limit.
  const fileRoute = { config: { rateLimit: false } } as const;
  app.get('/versions/:id/source', fileRoute, async (req, reply) => {
    const principal = callerOf(req);
    const vc = await versionAccess(ctx, principal, (req.params as { id: string }).id);
    if (!canDownloadSource(vc.grant)) throw notFound('Version');
    // pdf.js reads PDFs in ranges for viewing; only a whole-file request counts as a download.
    if (!req.headers.range) {
      if (principal.type === 'guest' && principal.link)
        await logLinkEvent(ctx, principal.link.id, 'download', {
          guestId: principal.guest?.id ?? null,
          proofId: vc.proof.id,
          ip: req.ip,
        });
      await audit(ctx, {
        actorId: principal.type === 'user' ? principal.id : null,
        action: 'version.download',
        targetType: 'version',
        targetId: vc.version.id,
        metadata: { principalType: principal.type, principalId: principal.id },
        ip: req.ip,
      });
    }
    const st = await ctx.storage.stat(vc.version.source_key);
    if (!st) throw notFound('File');
    const size = st.size;
    contentHeaders(reply);
    reply
      .header('Content-Type', vc.version.mime)
      .header('Accept-Ranges', 'bytes')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header(
        'Content-Disposition',
        `attachment; filename="${asciiName(vc.version.original_name)}"; filename*=UTF-8''${encodeURIComponent(vc.version.original_name)}`,
      );
    const range = parseRange(req.headers.range, size);
    if (range === 'invalid')
      return reply.code(416).header('Content-Range', `bytes */${size}`).send();
    if (range) {
      reply
        .code(206)
        .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
        .header('Content-Length', String(range.end - range.start + 1));
      return reply.send(await ctx.storage.get(vc.version.source_key, range));
    }
    reply.header('Content-Length', String(size));
    return reply.send(await ctx.storage.get(vc.version.source_key));
  });

  // Renditions: content-addressed by render job id, so they're cached as immutable.
  app.get('/versions/:id/r/*', fileRoute, async (req, reply) => {
    const principal = callerOf(req);
    const { id, '*': rel } = req.params as { id: string; '*': string };
    if (!RENDITION_PATH.test(rel)) throw notFound('File');
    const vc = await versionAccess(ctx, principal, id);
    if (!rel.startsWith(`${vc.version.render_rev}/`)) throw notFound('File');
    const key = `proofs/${vc.version.proof_id}/v${vc.version.number}/r/${rel}`;
    const st = await ctx.storage.stat(key);
    if (!st) throw notFound('File');
    contentHeaders(reply);
    reply
      .header('Content-Type', TYPES[rel.split('.').pop()!] ?? 'application/octet-stream')
      .header('Cache-Control', 'private, max-age=31536000, immutable');
    // Proxies are played, so they're seekable.
    return sendRanged(reply, req.headers.range, st.size, (r) => ctx.storage.get(key, r));
  });

  // Video and audio play from the original, inline, with byte ranges for seeking. Playing is
  // viewing: it needs view access only, isn't logged as a download, and never shows a
  // download prompt (ADR 0013).
  app.get('/versions/:id/play', fileRoute, async (req, reply) => {
    const principal = callerOf(req);
    const vc = await versionAccess(ctx, principal, (req.params as { id: string }).id);
    if (!/^(video|audio)\//.test(vc.version.mime)) throw notFound('File');
    const st = await ctx.storage.stat(vc.version.source_key);
    if (!st) throw notFound('File');
    contentHeaders(reply);
    reply
      .header('Content-Type', vc.version.mime)
      .header('Content-Disposition', 'inline')
      .header('Cache-Control', 'private, max-age=31536000, immutable');
    return sendRanged(reply, req.headers.range, st.size, (r) =>
      ctx.storage.get(vc.version.source_key, r),
    );
  });
}

async function sendRanged(
  reply: FastifyReply,
  header: string | undefined,
  size: number,
  get: (r?: { start: number; end: number }) => Promise<NodeJS.ReadableStream>,
) {
  reply.header('Accept-Ranges', 'bytes');
  const range = parseRange(header, size);
  if (range === 'invalid') return reply.code(416).header('Content-Range', `bytes */${size}`).send();
  if (range) {
    reply
      .code(206)
      .header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
      .header('Content-Length', String(range.end - range.start + 1));
    return reply.send(await get(range));
  }
  reply.header('Content-Length', String(size));
  return reply.send(await get());
}

export function parseRange(header: string | undefined, size: number) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return 'invalid' as const;
  let start: number;
  let end: number;
  if (!m[1]) {
    const suffix = Number(m[2]);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return 'invalid' as const;
  return { start, end };
}

const asciiName = (s: string) => s.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
