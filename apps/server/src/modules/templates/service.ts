// SPDX-License-Identifier: AGPL-3.0-only
// Workflow templates (PRD D-4): saved stage plans with default reviewers, at org level (admins)
// or project level (its managers). Applying one sets a proof's stages; a project's default
// template (or the org's) is applied to every new proof, and can start the review at once.
import {
  canManageOrgTemplates,
  canManageProjectTemplates,
  canManageReview,
  isAdmin,
  type OnNewVersion,
  type TemplateStage,
  type WorkflowTemplate,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { UsersTable, WorkflowTemplatesTable } from '../../db/schema.js';
import { forbidden, HttpError, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { userPrincipal } from '../../lib/principal.js';
import { nowIso } from '../../lib/time.js';
import { proofAccess, type ProofAccess } from '../proofs/access.js';
import { actorOf, projectFor } from '../projects/service.js';
import { sendForReview, updateWorkflow, type StageSpec } from '../workflow/service.js';

export interface TemplateBody {
  name: string;
  description: string;
  onNewVersion: OnNewVersion;
  startOnUpload: boolean;
  stages: TemplateStage[];
}

export function toTemplate(r: WorkflowTemplatesTable, canEdit: boolean): WorkflowTemplate {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    scope: r.project_id ? 'project' : 'org',
    projectId: r.project_id,
    onNewVersion: r.on_new_version as OnNewVersion,
    startOnUpload: !!r.start_on_upload,
    stages: json<TemplateStage[]>(r.stages_json, []),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    canEdit,
  };
}

async function canEdit(ctx: Ctx, user: UsersTable, r: WorkflowTemplatesTable) {
  if (!r.project_id) return canManageOrgTemplates(actorOf(user));
  try {
    const pc = await projectFor(ctx, user, r.project_id);
    return canManageProjectTemplates(pc.actor, pc.access);
  } catch {
    return false;
  }
}

/** Org templates, plus the project's own (or every project template the caller can see). */
export async function listTemplates(ctx: Ctx, user: UsersTable, projectId?: string) {
  let q = ctx.db.selectFrom('workflow_templates').selectAll().orderBy('name');
  if (projectId) {
    await projectFor(ctx, user, projectId);
    q = q.where((eb) => eb.or([eb('project_id', 'is', null), eb('project_id', '=', projectId)]));
  } else if (!isAdmin(actorOf(user))) {
    q = q.where((eb) =>
      eb.or([
        eb('project_id', 'is', null),
        eb(
          'project_id',
          'in',
          eb.selectFrom('project_members').select('project_id').where('user_id', '=', user.id),
        ),
      ]),
    );
  }
  const rows = await q.execute();
  const out: WorkflowTemplate[] = [];
  for (const r of rows) out.push(toTemplate(r, await canEdit(ctx, user, r)));
  return out;
}

async function visibleTemplate(ctx: Ctx, user: UsersTable, id: string) {
  const r = await ctx.db
    .selectFrom('workflow_templates')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  if (!r) throw notFound('Template');
  if (r.project_id) {
    try {
      await projectFor(ctx, user, r.project_id);
    } catch {
      throw notFound('Template');
    }
  }
  return r;
}

export async function getTemplate(ctx: Ctx, user: UsersTable, id: string) {
  const r = await visibleTemplate(ctx, user, id);
  return toTemplate(r, await canEdit(ctx, user, r));
}

export async function createTemplate(
  ctx: Ctx,
  user: UsersTable,
  body: TemplateBody & { projectId: string | null },
) {
  if (body.projectId) {
    const pc = await projectFor(ctx, user, body.projectId);
    if (!canManageProjectTemplates(pc.actor, pc.access))
      throw forbidden('Only project managers can save templates for this project');
  } else if (!canManageOrgTemplates(actorOf(user)))
    throw forbidden('Only admins can save templates for everyone');
  const now = nowIso();
  const id = ulid();
  await ctx.db
    .insertInto('workflow_templates')
    .values({
      id,
      name: body.name,
      description: body.description,
      project_id: body.projectId,
      on_new_version: body.onNewVersion,
      start_on_upload: body.startOnUpload ? 1 : 0,
      stages_json: JSON.stringify(body.stages),
      created_by: user.id,
      created_at: now,
      updated_at: now,
    })
    .execute();
  return getTemplate(ctx, user, id);
}

export async function updateTemplate(
  ctx: Ctx,
  user: UsersTable,
  id: string,
  patch: Partial<TemplateBody>,
) {
  const r = await visibleTemplate(ctx, user, id);
  if (!(await canEdit(ctx, user, r))) throw forbidden('You can’t change this template');
  await ctx.db
    .updateTable('workflow_templates')
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.onNewVersion !== undefined ? { on_new_version: patch.onNewVersion } : {}),
      ...(patch.startOnUpload !== undefined
        ? { start_on_upload: patch.startOnUpload ? 1 : 0 }
        : {}),
      ...(patch.stages !== undefined ? { stages_json: JSON.stringify(patch.stages) } : {}),
      updated_at: nowIso(),
    })
    .where('id', '=', id)
    .execute();
  return getTemplate(ctx, user, id);
}

export async function deleteTemplate(ctx: Ctx, user: UsersTable, id: string) {
  const r = await visibleTemplate(ctx, user, id);
  if (!(await canEdit(ctx, user, r))) throw forbidden('You can’t delete this template');
  await ctx.db.deleteFrom('workflow_templates').where('id', '=', id).execute();
  // Defaults that pointed at it fall back to none.
  await ctx.db
    .updateTable('projects')
    .set({ default_template_id: null })
    .where('default_template_id', '=', id)
    .execute();
  if (ctx.settings.get().defaultTemplateId === id)
    await ctx.settings.update({ defaultTemplateId: null });
}

/** Template stages as stage specs for this proof, dropping people who can no longer review. */
async function specsOf(ctx: Ctx, stages: TemplateStage[]): Promise<StageSpec[]> {
  const ids = [...new Set(stages.flatMap((s) => s.reviewers.map((r) => r.userId)).filter(Boolean))];
  const ok = new Set(
    ids.length
      ? (
          await ctx.db
            .selectFrom('users')
            .select('id')
            .where('id', 'in', ids as string[])
            .where('deactivated_at', 'is', null)
            .where('role', '!=', 'bot')
            .execute()
        ).map((u) => u.id)
      : [],
  );
  return stages.map((s) => ({
    name: s.name,
    rule: s.rule,
    quorumN: s.quorumN,
    deadlineHours: s.deadlineHours,
    autoStart: s.autoStart,
    lockOnApprove: s.lockOnApprove,
    reminders: s.reminders,
    reviewers: s.reviewers
      .filter((r) => (r.userId ? ok.has(r.userId) : !!r.email))
      .map((r) => ({
        userId: r.userId,
        email: r.email,
        name: r.name,
        role: r.role,
        allowDownload: r.allowDownload,
      })),
  }));
}

/** Replace a proof's stages with a template's. Stages already under way stay. */
export async function applyTemplate(
  ctx: Ctx,
  pa: ProofAccess,
  user: UsersTable,
  templateId: string,
) {
  const t = await visibleTemplate(ctx, user, templateId);
  if (t.project_id && t.project_id !== pa.proof.project_id) throw notFound('Template');
  const started = await ctx.db
    .selectFrom('proof_stages')
    .select(['id', 'status'])
    .where('proof_id', '=', pa.proof.id)
    .where('status', '!=', 'pending')
    .orderBy('position')
    .execute();
  if (started.length)
    throw new HttpError(
      409,
      'conflict',
      'This proof’s review has started. Change its stages instead of applying a template.',
    );
  return updateWorkflow(
    ctx,
    pa,
    { id: user.id, name: user.display_name },
    {
      onNewVersion: t.on_new_version as OnNewVersion,
      stages: await specsOf(ctx, json<TemplateStage[]>(t.stages_json, [])),
    },
  );
}

/**
 * A new proof: apply the project's default template (or the org's), as the uploader. If the
 * template says so, start the review right away. Failures are logged, never block the upload.
 */
export async function applyDefaultTemplate(ctx: Ctx, proofId: string, uploaderId: string) {
  const proof = await ctx.db
    .selectFrom('proofs')
    .innerJoin('projects', 'projects.id', 'proofs.project_id')
    .select(['proofs.id', 'projects.default_template_id'])
    .where('proofs.id', '=', proofId)
    .executeTakeFirst();
  const templateId = proof?.default_template_id ?? ctx.settings.get().defaultTemplateId;
  if (!proof || !templateId) return;
  const t = await ctx.db
    .selectFrom('workflow_templates')
    .selectAll()
    .where('id', '=', templateId)
    .executeTakeFirst();
  const user = await ctx.db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', uploaderId)
    .executeTakeFirst();
  if (!t || !user) return;
  const pa = await proofAccess(ctx, userPrincipal(user), proofId);
  if (!canManageReview(pa.grant)) return;
  const stages = await specsOf(ctx, json<TemplateStage[]>(t.stages_json, []));
  const inviter = { id: user.id, name: user.display_name };
  const onNewVersion = t.on_new_version as OnNewVersion;
  if (t.start_on_upload && stages.some((s) => s.reviewers.some((r) => r.role !== 'viewer')))
    await sendForReview(ctx, pa, inviter, {
      reviewers: [],
      rule: 'all',
      quorumN: null,
      dueAt: null,
      message: '',
      stages,
      onNewVersion,
    });
  else await updateWorkflow(ctx, pa, inviter, { onNewVersion, stages });
}
