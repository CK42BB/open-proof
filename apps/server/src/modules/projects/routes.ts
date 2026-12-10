// SPDX-License-Identifier: AGPL-3.0-only
// Project, member and folder endpoints. Flow: auth → schema → policy → service → publish.
import type { FastifyInstance } from 'fastify';
import {
  isAdmin,
  AddProjectMemberInput,
  canCreateProject,
  canEditProjectContent,
  canManageProject,
  CreateFolderInput,
  CreateProjectInput,
  UpdateFolderInput,
  UpdateProjectInput,
  UpdateProjectMemberInput,
  type Folder,
  type Project,
  type ProjectMember,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { encryptAtRest } from '../../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { projectAudience, publishToProject } from '../../realtime/publish.js';
import { audit } from '../admin/audit.js';
import { deleteProofFiles, deleteProofRows } from '../proofs/service.js';
import {
  actorOf,
  folderIn,
  getProject,
  isSelfOrDescendant,
  listMembers,
  listProjects,
  projectFor,
  publishProject,
  toFolder,
} from './service.js';

export function projectRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/projects',
    summary: 'Projects you can see (all of them for owners and admins)',
    tags: ['projects'],
    handler: async ({ user }): Promise<{ items: Project[] }> => ({
      items: await listProjects(ctx, user),
    }),
  });

  route(app, ctx, {
    method: 'POST',
    url: '/projects',
    summary: 'Create a project; you become its manager',
    tags: ['projects'],
    body: CreateProjectInput,
    handler: async ({ body, user, ip }): Promise<Project> => {
      if (!canCreateProject(actorOf(user))) throw forbidden();
      const id = ulid();
      const now = nowIso();
      await ctx.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('projects')
          .values({
            id,
            name: body.name,
            description: body.description,
            client: body.client,
            status: 'active',
            due_at: body.dueAt ?? null,
            created_by: user.id,
            created_at: now,
            archived_at: null,
            chat_webhook_url_enc: null,
            default_template_id: null,
            legal_hold: 0,
            last_activity_at: now,
          })
          .execute();
        await trx
          .insertInto('project_members')
          .values({ project_id: id, user_id: user.id, role: 'manager', created_at: now })
          .execute();
      });
      await audit(ctx, {
        actorId: user.id,
        action: 'project.create',
        targetType: 'project',
        targetId: id,
        ip,
      });
      await publishProject(ctx, id, 'project.created');
      return getProject(ctx, await projectFor(ctx, user, id));
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/projects/:id',
    summary: 'One project, with its folders and members',
    tags: ['projects'],
    handler: async ({
      params,
      user,
    }): Promise<{ project: Project; folders: Folder[]; members: ProjectMember[] }> => {
      const pc = await projectFor(ctx, user, params.id!);
      const folders = await ctx.db
        .selectFrom('folders')
        .selectAll()
        .where('project_id', '=', pc.project.id)
        .orderBy('position')
        .orderBy('name')
        .execute();
      return {
        project: await getProject(ctx, pc),
        folders: folders.map(toFolder),
        members: await listMembers(ctx, pc.project.id),
      };
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/projects/:id',
    summary: 'Rename, describe, set a due date, or archive / unarchive a project',
    tags: ['projects'],
    body: UpdateProjectInput,
    handler: async ({ params, body, user, ip }): Promise<Project> => {
      const pc = await projectFor(ctx, user, params.id!);
      if (!canManageProject(pc.actor, pc.access))
        throw forbidden('Only project managers can change this project');
      const patch: Record<string, string | null> = {};
      if (body.chatWebhookUrl !== undefined) {
        // An outbound URL: only org admins may set one (server rule: admin-configured hosts only).
        if (!isAdmin(pc.actor)) throw forbidden('Only org admins can connect a project to Chat');
        patch.chat_webhook_url_enc = body.chatWebhookUrl
          ? encryptAtRest(ctx.config.secret, body.chatWebhookUrl)
          : null;
        await audit(ctx, {
          actorId: user.id,
          action: body.chatWebhookUrl ? 'project.chat_connect' : 'project.chat_disconnect',
          targetType: 'project',
          targetId: pc.project.id,
          ip,
        });
      }
      if (body.name !== undefined) patch.name = body.name;
      if (body.description !== undefined) patch.description = body.description;
      if (body.client !== undefined) patch.client = body.client;
      if (body.dueAt !== undefined) patch.due_at = body.dueAt;
      if (body.defaultTemplateId !== undefined) {
        if (body.defaultTemplateId) {
          const t = await ctx.db
            .selectFrom('workflow_templates')
            .select('project_id')
            .where('id', '=', body.defaultTemplateId)
            .executeTakeFirst();
          if (!t || (t.project_id && t.project_id !== pc.project.id)) throw notFound('Template');
        }
        patch.default_template_id = body.defaultTemplateId;
      }
      if (body.legalHold !== undefined) {
        // Legal hold overrides retention policy: org admins only, and always audited.
        if (!isAdmin(pc.actor)) throw forbidden('Only org admins can place a legal hold');
        (patch as Record<string, unknown>).legal_hold = body.legalHold ? 1 : 0;
        await audit(ctx, {
          actorId: user.id,
          action: body.legalHold ? 'project.legal_hold' : 'project.legal_hold_release',
          targetType: 'project',
          targetId: pc.project.id,
          ip,
        });
      }
      if (body.archived !== undefined) {
        patch.status = body.archived ? 'archived' : 'active';
        patch.archived_at = body.archived ? nowIso() : null;
      }
      if (Object.keys(patch).length) {
        await ctx.db.updateTable('projects').set(patch).where('id', '=', pc.project.id).execute();
        // Unarchived: previews that retention removed are prepared again.
        if (body.archived === false) await restorePurged(ctx, pc.project.id);
        if (body.archived !== undefined)
          await audit(ctx, {
            actorId: user.id,
            action: body.archived ? 'project.archive' : 'project.unarchive',
            targetType: 'project',
            targetId: pc.project.id,
            ip,
          });
        await publishProject(ctx, pc.project.id, 'project.updated');
      }
      return getProject(ctx, await projectFor(ctx, user, pc.project.id));
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/projects/:id',
    summary: 'Delete a project with all its proofs, versions and comments',
    tags: ['projects'],
    handler: async ({ params, user, ip }) => {
      const pc = await projectFor(ctx, user, params.id!);
      if (!canManageProject(pc.actor, pc.access))
        throw forbidden('Only project managers can delete this project');
      await deleteProject(ctx, pc.project, { actorId: user.id, ip, action: 'project.delete' });
    },
  });

  // ----- Members -----

  route(app, ctx, {
    method: 'POST',
    url: '/projects/:id/members',
    summary: 'Add someone to a project with a role',
    tags: ['projects'],
    body: AddProjectMemberInput,
    handler: async ({ params, body, user, ip }): Promise<ProjectMember[]> => {
      const pc = await projectFor(ctx, user, params.id!);
      if (!canManageProject(pc.actor, pc.access))
        throw forbidden('Only project managers can add people');
      const target = await ctx.db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', body.userId)
        .executeTakeFirst();
      if (!target || target.deactivated_at) throw notFound('User');
      if (target.role === 'bot' && body.role === 'manager')
        throw badRequest('Bots can’t manage projects');
      const existing = await ctx.db
        .selectFrom('project_members')
        .select('role')
        .where('project_id', '=', pc.project.id)
        .where('user_id', '=', target.id)
        .executeTakeFirst();
      if (existing) throw conflict(`${target.display_name} is already in this project`);
      await ctx.db
        .insertInto('project_members')
        .values({
          project_id: pc.project.id,
          user_id: target.id,
          role: body.role,
          created_at: nowIso(),
        })
        .execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'project.member_add',
        targetType: 'project',
        targetId: pc.project.id,
        metadata: { userId: target.id, role: body.role },
        ip,
      });
      await publishProject(ctx, pc.project.id, 'project.updated');
      return listMembers(ctx, pc.project.id);
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/projects/:id/members/:userId',
    summary: 'Change someone’s role in a project',
    tags: ['projects'],
    body: UpdateProjectMemberInput,
    handler: async ({ params, body, user, ip }): Promise<ProjectMember[]> => {
      const pc = await projectFor(ctx, user, params.id!);
      if (!canManageProject(pc.actor, pc.access))
        throw forbidden('Only project managers can change roles');
      const r = await ctx.db
        .updateTable('project_members')
        .set({ role: body.role })
        .where('project_id', '=', pc.project.id)
        .where('user_id', '=', params.userId!)
        .executeTakeFirst();
      if (!Number(r.numUpdatedRows)) throw notFound('Member');
      await audit(ctx, {
        actorId: user.id,
        action: 'project.member_role',
        targetType: 'project',
        targetId: pc.project.id,
        metadata: { userId: params.userId, role: body.role },
        ip,
      });
      await publishProject(ctx, pc.project.id, 'project.updated');
      return listMembers(ctx, pc.project.id);
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/projects/:id/members/:userId',
    summary: 'Remove someone from a project (managers, or yourself)',
    tags: ['projects'],
    handler: async ({ params, user, ip }) => {
      const pc = await projectFor(ctx, user, params.id!);
      const self = params.userId === user.id;
      if (!self && !canManageProject(pc.actor, pc.access))
        throw forbidden('Only project managers can remove people');
      const members = await listMembers(ctx, pc.project.id);
      const target = members.find((m) => m.userId === params.userId);
      if (!target) throw notFound('Member');
      if (target.role === 'manager' && members.filter((m) => m.role === 'manager').length === 1)
        throw conflict('A project needs at least one manager. Make someone else a manager first.');
      await ctx.db
        .deleteFrom('project_members')
        .where('project_id', '=', pc.project.id)
        .where('user_id', '=', params.userId!)
        .execute();
      await audit(ctx, {
        actorId: user.id,
        action: 'project.member_remove',
        targetType: 'project',
        targetId: pc.project.id,
        metadata: { userId: params.userId },
        ip,
      });
      const gone = await ctx.db
        .selectFrom('users')
        .select('role')
        .where('id', '=', params.userId!)
        .executeTakeFirst();
      if (gone && gone.role !== 'owner' && gone.role !== 'admin')
        ctx.hub.sendToUsers([params.userId!], 'project.removed', { projectId: pc.project.id });
      await publishProject(ctx, pc.project.id, 'project.updated');
    },
  });

  // ----- Folders -----

  route(app, ctx, {
    method: 'POST',
    url: '/projects/:id/folders',
    summary: 'Create a folder (optionally inside another folder)',
    tags: ['projects'],
    body: CreateFolderInput,
    handler: async ({ params, body, user }): Promise<Folder> => {
      const pc = await projectFor(ctx, user, params.id!);
      if (!canEditProjectContent(pc.actor, pc.access)) throw forbidden();
      if (body.parentId) await folderIn(ctx, pc.project.id, body.parentId);
      const siblings = await ctx.db
        .selectFrom('folders')
        .select((eb) => eb.fn.max('position').as('max'))
        .where('project_id', '=', pc.project.id)
        .executeTakeFirst();
      const row = {
        id: ulid(),
        project_id: pc.project.id,
        parent_id: body.parentId ?? null,
        name: body.name,
        position: Number(siblings?.max ?? -1) + 1,
        created_at: nowIso(),
      };
      await ctx.db.insertInto('folders').values(row).execute();
      const folder = toFolder(row);
      await publishToProject(ctx, pc.project.id, 'folder.created', { folder });
      return folder;
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/folders/:id',
    summary: 'Rename, move or reorder a folder',
    tags: ['projects'],
    body: UpdateFolderInput,
    handler: async ({ params, body, user }): Promise<Folder> => {
      const f = await ctx.db
        .selectFrom('folders')
        .selectAll()
        .where('id', '=', params.id!)
        .executeTakeFirst();
      if (!f) throw notFound('Folder');
      const pc = await projectFor(ctx, user, f.project_id).catch(() => {
        throw notFound('Folder');
      });
      if (!canEditProjectContent(pc.actor, pc.access)) throw forbidden();
      const patch: Record<string, string | number | null> = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.position !== undefined) patch.position = body.position;
      if (body.parentId !== undefined) {
        if (body.parentId) {
          await folderIn(ctx, f.project_id, body.parentId);
          if (await isSelfOrDescendant(ctx, f.id, body.parentId))
            throw badRequest('A folder can’t move inside itself');
        }
        patch.parent_id = body.parentId;
      }
      if (Object.keys(patch).length)
        await ctx.db.updateTable('folders').set(patch).where('id', '=', f.id).execute();
      const folder = toFolder(await folderIn(ctx, f.project_id, f.id));
      await publishToProject(ctx, f.project_id, 'folder.updated', { folder });
      return folder;
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/folders/:id',
    summary: 'Delete a folder. Its proofs move up to the project root; subfolders are removed.',
    tags: ['projects'],
    handler: async ({ params, user }) => {
      const f = await ctx.db
        .selectFrom('folders')
        .selectAll()
        .where('id', '=', params.id!)
        .executeTakeFirst();
      if (!f) throw notFound('Folder');
      const pc = await projectFor(ctx, user, f.project_id).catch(() => {
        throw notFound('Folder');
      });
      if (!canEditProjectContent(pc.actor, pc.access)) throw forbidden();
      // Collect the subtree so its proofs land at the root rather than disappearing.
      const all = await ctx.db
        .selectFrom('folders')
        .select(['id', 'parent_id'])
        .where('project_id', '=', f.project_id)
        .execute();
      const ids = new Set([f.id]);
      for (let grew = true; grew;) {
        grew = false;
        for (const x of all)
          if (x.parent_id && ids.has(x.parent_id) && !ids.has(x.id)) {
            ids.add(x.id);
            grew = true;
          }
      }
      await ctx.db.transaction().execute(async (trx) => {
        await trx
          .updateTable('proofs')
          .set({ folder_id: null })
          .where('folder_id', 'in', [...ids])
          .execute();
        await trx
          .deleteFrom('folders')
          .where('id', 'in', [...ids])
          .execute();
      });
      await publishToProject(ctx, f.project_id, 'folder.deleted', {
        folderId: f.id,
        projectId: f.project_id,
      });
    },
  });
}

/** Delete a project, its proofs and their files (by a manager, or by retention). */
export async function deleteProject(
  ctx: Ctx,
  project: { id: string; name: string },
  by: { actorId: string | null; ip: string | null; action: string },
) {
  const proofs = await ctx.db
    .selectFrom('proofs')
    .select('id')
    .where('project_id', '=', project.id)
    .execute();
  // Tell everyone who could see it before the membership rows disappear.
  const audience = await projectAudience(ctx, project.id);
  await deleteProofRows(
    ctx,
    proofs.map((p) => p.id),
  );
  await ctx.db.deleteFrom('projects').where('id', '=', project.id).execute();
  for (const p of proofs) await deleteProofFiles(ctx, p.id);
  await audit(ctx, {
    actorId: by.actorId,
    action: by.action,
    targetType: 'project',
    targetId: project.id,
    metadata: { name: project.name, proofs: proofs.length },
    ip: by.ip,
  });
  ctx.hub.sendToUsers(audience, 'project.removed', { projectId: project.id });
}

/** Versions whose previews retention removed get prepared again. */
export async function restorePurged(ctx: Ctx, projectId: string) {
  const versions = await ctx.db
    .selectFrom('proof_versions')
    .innerJoin('proofs', 'proofs.id', 'proof_versions.proof_id')
    .select('proof_versions.id')
    .where('proofs.project_id', '=', projectId)
    .where('proof_versions.render_status', '=', 'purged')
    .execute();
  for (const v of versions) {
    await ctx.db
      .updateTable('proof_versions')
      .set({ render_status: 'queued' })
      .where('id', '=', v.id)
      .execute();
    await ctx.renders.enqueue(v.id);
  }
  if (versions.length) ctx.renders.kick();
}
