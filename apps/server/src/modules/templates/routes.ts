// SPDX-License-Identifier: AGPL-3.0-only
// Workflow templates (PRD D-4): list, create, change, delete, and apply to a proof.
import type { FastifyInstance } from 'fastify';
import {
  ApplyTemplateInput,
  canManageReview,
  id,
  TemplateInput,
  UpdateTemplateInput,
  type WorkflowTemplate,
} from '@opensuite/proof-shared';
import { z } from 'zod';
import type { Ctx } from '../../context.js';
import { forbidden } from '../../lib/errors.js';
import { route } from '../../lib/route.js';
import { proofAccess } from '../proofs/access.js';
import { reviewState } from '../workflow/service.js';
import {
  applyTemplate,
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  updateTemplate,
} from './service.js';

export function templateRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/workflow-templates',
    summary: 'Workflow templates: the org’s and those of projects you can see',
    tags: ['review'],
    query: z.object({ projectId: id.optional() }),
    handler: async ({ query, user }): Promise<{ items: WorkflowTemplate[] }> => ({
      items: await listTemplates(ctx, user, query.projectId),
    }),
  });

  route(app, ctx, {
    method: 'POST',
    url: '/workflow-templates',
    summary:
      'Save a workflow template (no projectId: for everyone, admins only; with one: that project, its managers)',
    tags: ['review'],
    body: TemplateInput,
    handler: async ({ body, user }): Promise<WorkflowTemplate> => createTemplate(ctx, user, body),
  });

  route(app, ctx, {
    method: 'GET',
    url: '/workflow-templates/:id',
    summary: 'One workflow template',
    tags: ['review'],
    handler: async ({ params, user }): Promise<WorkflowTemplate> =>
      getTemplate(ctx, user, params.id!),
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/workflow-templates/:id',
    summary: 'Change a workflow template (proofs it was applied to keep their stages)',
    tags: ['review'],
    body: UpdateTemplateInput,
    handler: async ({ params, body, user }): Promise<WorkflowTemplate> =>
      updateTemplate(ctx, user, params.id!, body),
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/workflow-templates/:id',
    summary: 'Delete a workflow template (defaults that used it fall back to none)',
    tags: ['review'],
    handler: async ({ params, user }) => {
      await deleteTemplate(ctx, user, params.id!);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/workflow/apply',
    summary: 'Use a template’s stages and reviewers for a proof whose review hasn’t started',
    tags: ['review'],
    body: ApplyTemplateInput,
    handler: async ({ params, body, user, principal }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      if (!canManageReview(pa.grant))
        throw forbidden('Only a project manager or the proof’s owner can change its review');
      const r = await applyTemplate(ctx, pa, user, body.templateId);
      return {
        review: await reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id)),
        links: r.links,
      };
    },
  });
}
