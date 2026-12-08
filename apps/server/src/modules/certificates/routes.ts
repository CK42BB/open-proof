// SPDX-License-Identifier: AGPL-3.0-only
// Approval certificates (PRD D-8): create one, list them, download the PDF, and verify a
// certificate against the live record (internal people with access to the proof).
import type { FastifyInstance } from 'fastify';
import {
  canCertify,
  CertificateQuery,
  type CertificateRecord,
  type PrincipalType,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { HttpError, notFound } from '../../lib/errors.js';
import { userPrincipal } from '../../lib/principal.js';
import { requireTokenScope, route } from '../../lib/route.js';
import { audit } from '../admin/audit.js';
import { proofAccess } from '../proofs/access.js';
import { certificateKey, certificateRecord, createCertificate } from './service.js';

interface CertificateSummary {
  id: string;
  versionId: string | null;
  versionNumber: number | null;
  createdAt: string;
  createdBy: { type: PrincipalType; id: string; name: string };
}

export function certificateRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/certificates',
    scope: 'decisions:write',
    summary:
      'Make an approval certificate (PDF) for the whole proof or one version; returns the record it shows',
    tags: ['review'],
    body: CertificateQuery,
    rateLimit: { max: 30, timeWindow: '1 hour' },
    handler: async ({ params, body, user, principal, ip }): Promise<CertificateRecord> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      if (!canCertify(pa.grant)) throw notFound('Proof');
      const c = await createCertificate(ctx, pa.proof.id, body.versionId ?? null, user);
      await audit(ctx, {
        actorId: user.id,
        action: 'certificate.create',
        targetType: 'proof',
        targetId: pa.proof.id,
        metadata: { certificateId: c.id, versionId: body.versionId ?? null },
        ip,
      });
      return c;
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/certificates',
    scope: 'decisions:read',
    summary: 'Certificates made for a proof, newest first',
    tags: ['review'],
    handler: async ({ params, principal }): Promise<{ items: CertificateSummary[] }> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      if (!canCertify(pa.grant)) throw notFound('Proof');
      const rows = await ctx.db
        .selectFrom('certificates as c')
        .innerJoin('users', 'users.id', 'c.created_by')
        .leftJoin('proof_versions as v', 'v.id', 'c.version_id')
        .select([
          'c.id',
          'c.version_id',
          'c.created_at',
          'users.id as uid',
          'users.display_name',
          'v.number',
        ])
        .where('c.proof_id', '=', pa.proof.id)
        .orderBy('c.id', 'desc')
        .limit(100)
        .execute();
      return {
        items: rows.map((r) => ({
          id: r.id,
          versionId: r.version_id,
          versionNumber: r.number ?? null,
          createdAt: r.created_at,
          createdBy: { type: 'user', id: r.uid, name: r.display_name },
        })),
      };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/certificates/:id',
    scope: 'decisions:read',
    summary:
      'Verify a certificate: the live record, and whether it still matches what the certificate shows',
    tags: ['review'],
    handler: async ({ params, principal }): Promise<CertificateRecord> => {
      const c = await certificateRecord(ctx, params.id!);
      const pa = await proofAccess(ctx, principal, c.proofId).catch(() => null);
      if (!pa || !canCertify(pa.grant)) throw notFound('Certificate');
      const { proofId: _p, ...rest } = c;
      return rest;
    },
  });

  ctx.routeDocs.push({
    method: 'GET',
    url: '/api/v1/certificates/:id/pdf',
    summary: 'Download a certificate’s PDF (attachment)',
    tags: ['review'],
    auth: 'user',
    scope: 'decisions:read',
  });
  app.get('/certificates/:id/pdf', async (req, reply) => {
    if (!req.auth) throw new HttpError(401, 'unauthorized', 'Authentication required');
    requireTokenScope(req.auth, 'decisions:read');
    const { id } = req.params as { id: string };
    const row = await ctx.db
      .selectFrom('certificates')
      .select(['id', 'proof_id'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Certificate');
    const pa = await proofAccess(ctx, userPrincipal(req.auth.user), row.proof_id).catch(() => null);
    if (!pa || !canCertify(pa.grant)) throw notFound('Certificate');
    const key = certificateKey(row.proof_id, row.id);
    const st = await ctx.storage.stat(key);
    if (!st) throw notFound('Certificate');
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Length', String(st.size))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header('Content-Disposition', `attachment; filename="certificate-${row.id}.pdf"`);
    return reply.send(await ctx.storage.get(key));
  });
}
