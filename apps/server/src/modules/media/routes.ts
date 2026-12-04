// SPDX-License-Identifier: AGPL-3.0-only
// Client-side media derivatives (ADR 0008, PRD §8.6): without server decoders, the uploader's
// browser (or the first internal viewer) reads a video or audio file and sends its poster,
// scrub thumbnails, waveform peaks and metadata here. They're previews: decisions always hash
// the original. Files are checked by their headers only; the API process never decodes them.
import type { FastifyInstance } from 'fastify';
import { DerivativesInput, type Version } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { conflict, HttpError, notFound } from '../../lib/errors.js';
import { route } from '../../lib/route.js';
import { versionAccess } from '../proofs/access.js';
import { renditionPrefix, versionDto } from '../proofs/service.js';
import {
  finishDerivatives,
  markUnplayable,
  acceptsDerivatives,
  FILE_NAME,
  IMAGE_TYPES,
  MAX_BYTES,
} from './service.js';

export function mediaRoutes(app: FastifyInstance, ctx: Ctx) {
  // Raw file bodies, scoped to this plugin so no other route parses them.
  void app.register(async (sub) => {
    sub.removeContentTypeParser('application/json');
    sub.addContentTypeParser(
      ['image/webp', 'image/jpeg', 'application/json'],
      { parseAs: 'buffer', bodyLimit: MAX_BYTES.peaks },
      (_req, body, done) => done(null, body),
    );
    route(sub, ctx, {
      method: 'PUT',
      url: '/versions/:id/derivatives/:rev/:name',
      summary:
        'Upload one derivative file (poster.webp|jpg, sprite-<n>.webp|jpg, peaks.json) before finishing with POST /versions/:id/derivatives',
      tags: ['media'],
      rateLimit: { max: 120, timeWindow: '1 minute' },
      handler: async ({ req, params, principal }) => {
        const vc = await versionAccess(ctx, principal, params.id!);
        if (principal.type !== 'user') throw notFound('Version');
        if (!acceptsDerivatives(vc.version))
          throw conflict('This version doesn’t need previews from a browser');
        const rev = params.rev!;
        const name = params.name!;
        if (!/^[0-9A-Z]{26}$/.test(rev) || rev === vc.version.render_rev) throw notFound('File');
        const m = FILE_NAME.exec(name);
        const kind = m?.[1] as keyof typeof MAX_BYTES | undefined;
        const ext = m?.[2] as 'webp' | 'jpg' | 'json' | undefined;
        if (!kind || !ext || (kind === 'peaks') !== (ext === 'json')) throw notFound('File');
        const body = req.body;
        const type = String(req.headers['content-type'] ?? '').split(';')[0];
        if (!Buffer.isBuffer(body) || !body.length)
          throw new HttpError(400, 'bad_request', 'Send the file as the request body');
        if (type !== (ext === 'json' ? 'application/json' : IMAGE_TYPES[ext]))
          throw new HttpError(415, 'unsupported_format', 'Wrong file type for this name');
        if (body.length > MAX_BYTES[kind])
          throw new HttpError(413, 'too_large', 'This preview file is too large');
        const prefix = renditionPrefix(vc.version.proof_id, vc.version.number, rev);
        const { Readable } = await import('node:stream');
        await ctx.storage.put(`${prefix}m/${name}`, Readable.from(body), body.length, type);
      },
    });
  });

  route(app, ctx, {
    method: 'POST',
    url: '/versions/:id/derivatives',
    summary:
      'Finish client-side previews for a video or audio version (metadata, poster, scrub thumbnails, peaks), or report that this browser can’t play it',
    tags: ['media'],
    body: DerivativesInput,
    rateLimit: { max: 30, timeWindow: '1 minute' },
    handler: async ({ params, body, principal, req }): Promise<Version> => {
      const vc = await versionAccess(ctx, principal, params.id!);
      if (principal.type !== 'user') throw notFound('Version');
      if (!acceptsDerivatives(vc.version))
        throw conflict('This version doesn’t need previews from a browser');
      if ('unplayable' in body)
        await markUnplayable(
          ctx,
          vc,
          body.unplayable.codec,
          String(req.headers['user-agent'] ?? ''),
        );
      else await finishDerivatives(ctx, vc, principal.id, body);
      return versionDto(ctx, vc.version.id);
    },
  });
}
