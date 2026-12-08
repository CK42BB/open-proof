// SPDX-License-Identifier: AGPL-3.0-only
// Labels (PRD O-4): org-defined, colored from the annotation palette, set on proofs by anyone who
// can edit the project's content. Lists filter by them.
import type { FastifyInstance } from 'fastify';
import {
  canLabelProof,
  canManageLabels,
  LabelInput,
  SetProofLabelsInput,
  UpdateLabelInput,
  type Label,
  type Proof,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { conflict, forbidden, HttpError, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { noteActivity } from '../activity/service.js';
import { audit } from '../admin/audit.js';
import { actorOf } from '../projects/service.js';
import { proofDto, proofFor, publishProof } from '../proofs/service.js';

const isUniqueViolation = (err: unknown) =>
  /UNIQUE|duplicate key/i.test(String((err as Error)?.message ?? ''));

const toLabel = (r: { id: string; name: string; color: number }): Label => ({
  id: r.id,
  name: r.name,
  color: r.color,
});

export function labelRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/labels',
    summary: 'The organization’s proof labels',
    tags: ['proofs'],
    handler: async (): Promise<{ items: Label[] }> => ({
      items: (await ctx.db.selectFrom('labels').selectAll().orderBy('name').execute()).map(toLabel),
    }),
  });

  route(app, ctx, {
    method: 'POST',
    url: '/labels',
    summary: 'Create a label (admins)',
    tags: ['proofs'],
    body: LabelInput,
    handler: async ({ body, user, ip }): Promise<Label> => {
      if (!canManageLabels(actorOf(user))) throw forbidden('Only admins manage labels');
      const id = ulid();
      try {
        await ctx.db
          .insertInto('labels')
          .values({ id, name: body.name, color: body.color, created_at: nowIso() })
          .execute();
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('A label with that name exists');
        throw err;
      }
      await audit(ctx, {
        actorId: user.id,
        action: 'label.create',
        targetType: 'label',
        targetId: id,
        metadata: { name: body.name },
        ip,
      });
      return { id, name: body.name, color: body.color };
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/labels/:id',
    summary: 'Rename or recolor a label (admins)',
    tags: ['proofs'],
    body: UpdateLabelInput,
    handler: async ({ params, body, user }): Promise<Label> => {
      if (!canManageLabels(actorOf(user))) throw forbidden('Only admins manage labels');
      const row = await ctx.db
        .selectFrom('labels')
        .selectAll()
        .where('id', '=', params.id!)
        .executeTakeFirst();
      if (!row) throw notFound('Label');
      try {
        await ctx.db
          .updateTable('labels')
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.color !== undefined ? { color: body.color } : {}),
          })
          .where('id', '=', row.id)
          .execute();
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('A label with that name exists');
        throw err;
      }
      return toLabel({ ...row, ...body });
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/labels/:id',
    summary: 'Delete a label and remove it from every proof (admins)',
    tags: ['proofs'],
    handler: async ({ params, user, ip }) => {
      if (!canManageLabels(actorOf(user))) throw forbidden('Only admins manage labels');
      await ctx.db.deleteFrom('proof_labels').where('label_id', '=', params.id!).execute();
      await ctx.db.deleteFrom('labels').where('id', '=', params.id!).execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'label.delete',
        targetType: 'label',
        targetId: params.id!,
        metadata: {},
        ip,
      });
    },
  });

  route(app, ctx, {
    method: 'PUT',
    url: '/proofs/:id/labels',
    summary: 'Set a proof’s labels',
    tags: ['proofs'],
    body: SetProofLabelsInput,
    handler: async ({ params, body, user }): Promise<Proof> => {
      const pc = await proofFor(ctx, user, params.id!);
      if (!canLabelProof(pc.actor, pc.access)) throw forbidden();
      const ids = [...new Set(body.labelIds)];
      const known = ids.length
        ? await ctx.db.selectFrom('labels').select(['id', 'name']).where('id', 'in', ids).execute()
        : [];
      if (known.length !== ids.length) throw new HttpError(400, 'bad_request', 'Unknown label');
      await ctx.db.transaction().execute(async (trx) => {
        await trx.deleteFrom('proof_labels').where('proof_id', '=', pc.proof.id).execute();
        for (const id of ids)
          await trx
            .insertInto('proof_labels')
            .values({ proof_id: pc.proof.id, label_id: id })
            .execute();
      });
      await noteActivity(ctx, {
        projectId: pc.proof.project_id,
        proofId: pc.proof.id,
        actor: { type: 'user', id: user.id },
        type: 'labels.changed',
        data: {
          labels: known
            .map((k) => k.name)
            .sort()
            .join(', '),
        },
      });
      await publishProof(ctx, pc.proof.id, 'proof.updated');
      return proofDto(ctx, pc.proof.id);
    },
  });
}
