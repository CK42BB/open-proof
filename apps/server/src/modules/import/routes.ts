// SPDX-License-Identifier: AGPL-3.0-only
// Import routes (admins only, PRD §6.13): upload an archive or connect a source, look at the
// preview, adjust it, run, read the report, undo.
import { createWriteStream } from 'node:fs';
import { rm, statfs } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { StartVendorImportInput, UpdateImportInput } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { badRequest, conflict, HttpError, notFound, tooLarge } from '../../lib/errors.js';
import { route } from '../../lib/route.js';
import { audit } from '../admin/audit.js';
import {
  createImport,
  discard,
  importRow,
  prepare,
  stagingFile,
  startRun,
  toRun,
  undo,
  updateOptions,
} from './service.js';

/** Leave this much disk free when accepting an archive. */
const DISK_MARGIN = 1024 * 1024 * 1024;

/** The review services we import from, by id, with their display names (nominative use). */
export const VENDOR_SOURCES: Record<string, string> = { ziflow: 'Ziflow', frameio: 'Frame.io' };

const ArchiveQuery = z.object({ name: z.string().trim().min(1).max(200).optional() });

async function found(ctx: Ctx, id: string) {
  const r = await importRow(ctx, id);
  if (!r) throw notFound('Import');
  return r;
}

export function importRoutes(app: FastifyInstance, ctx: Ctx) {
  // The archive is the raw request body, streamed to disk; scoped to this plugin.
  void app.register(async (sub) => {
    sub.addContentTypeParser(
      ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
      (_req, payload, done) => done(null, payload),
    );
    route(sub, ctx, {
      method: 'POST',
      url: '/imports/archive',
      summary:
        'Upload a .zip to import (the request body is the file, Content-Type application/zip). Returns the import; its preview follows.',
      tags: ['import'],
      auth: 'admin',
      query: ArchiveQuery,
      rateLimit: { max: 10, timeWindow: '1 minute' },
      handler: async ({ req, user, query, ip, reply }) => {
        const body = req.body as Readable | undefined;
        if (!body || typeof (body as Readable).pipe !== 'function')
          throw badRequest(
            'Send the .zip file as the request body (Content-Type: application/zip).',
          );
        const s = await statfs(ctx.config.dataDir);
        const room = Number(s.bavail) * Number(s.bsize) - DISK_MARGIN;
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > room)
          throw tooLarge('There isn’t enough free disk space on the server for this archive.');
        const row = await createImport(ctx, {
          source: 'archive',
          name: query.name ?? 'Archive',
          createdBy: user.id,
        });
        const file = stagingFile(ctx, row.id);
        let size = 0;
        const meter = new Transform({
          transform(chunk: Buffer, _e, cb) {
            size += chunk.length;
            if (size > room)
              return cb(
                tooLarge('There isn’t enough free disk space on the server for this archive.'),
              );
            cb(null, chunk);
          },
        });
        try {
          await pipeline(body, meter, createWriteStream(file));
        } catch (err) {
          await rm(file, { force: true });
          await ctx.db.deleteFrom('imports').where('id', '=', row.id).execute();
          if (err instanceof HttpError) throw err;
          throw badRequest('The upload stopped before the whole file arrived. Try again.');
        }
        if (size === 0) {
          await discard(ctx, row);
          throw badRequest('This file is empty.');
        }
        await audit(ctx, {
          actorId: user.id,
          action: 'import.created',
          targetType: 'import',
          targetId: row.id,
          ip,
          metadata: { source: 'archive', bytes: size },
        });
        ctx.tasks.run('import-prepare', () => prepare(ctx, row.id));
        reply.code(201);
        return toRun(row);
      },
    });
  });

  route(app, ctx, {
    method: 'POST',
    url: '/imports',
    summary:
      'Connect a review service with your own credential and read what it holds (no files yet). Returns the import; its preview follows.',
    tags: ['import'],
    auth: 'admin',
    body: StartVendorImportInput,
    rateLimit: { max: 10, timeWindow: '1 minute' },
    handler: async ({ user, body, ip, reply }) => {
      if (!(body.source in VENDOR_SOURCES))
        throw badRequest(
          `Unknown source. Choose one of: ${Object.keys(VENDOR_SOURCES).join(', ')}.`,
        );
      const credential =
        body.source === 'frameio'
          ? JSON.stringify({
              accessToken: body.credential,
              ...(body.refreshToken ? { refreshToken: body.refreshToken } : {}),
              ...(body.clientId ? { clientId: body.clientId } : {}),
              ...(body.clientSecret ? { clientSecret: body.clientSecret } : {}),
            })
          : body.credential;
      const row = await createImport(ctx, {
        source: body.source,
        name: body.name ?? VENDOR_SOURCES[body.source]!,
        createdBy: user.id,
        credential,
      });
      await audit(ctx, {
        actorId: user.id,
        action: 'import.created',
        targetType: 'import',
        targetId: row.id,
        ip,
        metadata: { source: body.source },
      });
      ctx.tasks.run('import-prepare', () => prepare(ctx, row.id));
      reply.code(201);
      return toRun(row);
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/imports/sources',
    summary: 'The review services this server can import from (besides a .zip archive)',
    tags: ['import'],
    auth: 'admin',
    handler: () => Object.entries(VENDOR_SOURCES).map(([id, name]) => ({ id, name })),
  });

  route(app, ctx, {
    method: 'GET',
    url: '/imports',
    summary: 'List imports, newest first',
    tags: ['import'],
    auth: 'admin',
    handler: async () =>
      (
        await ctx.db
          .selectFrom('imports')
          .selectAll()
          .orderBy('created_at', 'desc')
          .limit(100)
          .execute()
      ).map(toRun),
  });

  route(app, ctx, {
    method: 'GET',
    url: '/imports/:id',
    summary: 'One import: status, progress, preview and report',
    tags: ['import'],
    auth: 'admin',
    handler: async ({ params }) => toRun(await found(ctx, params.id!)),
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/imports/:id',
    summary:
      'Change what to import (projects, people, grouping, target project) and refresh the preview',
    tags: ['import'],
    auth: 'admin',
    body: UpdateImportInput,
    handler: async ({ params, body }) => {
      const r = await found(ctx, params.id!);
      if (r.status !== 'ready') throw conflict('This import can only be changed before it runs.');
      if (body.intoProjectId) {
        const p = await ctx.db
          .selectFrom('projects')
          .select('id')
          .where('id', '=', body.intoProjectId)
          .executeTakeFirst();
        if (!p) throw notFound('Project');
      }
      if (body.people) {
        const ids = [
          ...new Set(Object.values(body.people).filter((v) => v !== 'guest' && v !== 'skip')),
        ];
        if (ids.length) {
          const users = await ctx.db
            .selectFrom('users')
            .select('id')
            .where('id', 'in', ids)
            .where('role', '!=', 'bot')
            .execute();
          if (users.length !== ids.length)
            throw badRequest('Some people are mapped to accounts that don’t exist.');
        }
      }
      await updateOptions(ctx, r, body);
      return toRun((await importRow(ctx, r.id))!);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/imports/:id/run',
    summary: 'Start the import (or resume one that failed). Progress shows on GET /imports/:id.',
    tags: ['import'],
    auth: 'admin',
    handler: async ({ params, user, ip, reply }) => {
      const r = await found(ctx, params.id!);
      if (!['ready', 'failed'].includes(r.status) || (r.status === 'failed' && !r.preview_json))
        throw conflict(
          r.status === 'running'
            ? 'This import is already running.'
            : 'This import can’t be run in its current state.',
        );
      if (!(await startRun(ctx, r.id))) throw conflict('This import is already running.');
      await audit(ctx, {
        actorId: user.id,
        action: 'import.started',
        targetType: 'import',
        targetId: r.id,
        ip,
      });
      reply.code(202);
      return toRun((await importRow(ctx, r.id))!);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/imports/:id/undo',
    summary:
      'Remove everything this import created (projects, proofs, comments, decisions, guests nobody else uses)',
    tags: ['import'],
    auth: 'admin',
    handler: async ({ params, user }) => {
      const r = await found(ctx, params.id!);
      if (!['done', 'failed'].includes(r.status))
        throw conflict('Only a finished or stopped import can be undone.');
      await undo(ctx, r, user.id);
      return toRun((await importRow(ctx, r.id))!);
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/imports/:id',
    summary:
      'Discard an import that hasn’t run (or was undone), with its uploaded archive and saved credential',
    tags: ['import'],
    auth: 'admin',
    handler: async ({ params, reply }) => {
      const r = await found(ctx, params.id!);
      if (
        !['preparing', 'ready', 'failed', 'undone'].includes(r.status) ||
        (r.status === 'failed' && r.started_at)
      )
        throw conflict('Undo this import before discarding it.');
      await discard(ctx, r);
      reply.code(204);
    },
  });
}
