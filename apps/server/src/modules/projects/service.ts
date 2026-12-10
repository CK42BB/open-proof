// SPDX-License-Identifier: AGPL-3.0-only
// Projects, project members and folders (PRD O-1, O-2, O-5). Visibility is applied in SQL:
// org owners and admins see every project, everyone else only projects they belong to.
import type { Folder, Project, ProjectMember, ProjectRole } from '@opensuite/proof-shared';
import { projectRoleOf, type Actor, type ProjectAccess } from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type { FoldersTable, ProjectsTable, UsersTable } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { publishToProject } from '../../realtime/publish.js';

export const actorOf = (u: UsersTable): Actor => ({
  id: u.id,
  role: u.role as Actor['role'],
  deactivated: !!u.deactivated_at,
});

const isOrgAdmin = (u: UsersTable) => u.role === 'owner' || u.role === 'admin';

export interface ProjectContext {
  project: ProjectsTable;
  access: ProjectAccess;
  actor: Actor;
}

/** The project and the caller's access to it, or a 404 when they can't see it. */
export async function projectFor(
  ctx: Ctx,
  user: UsersTable,
  projectId: string,
): Promise<ProjectContext> {
  const project = await ctx.db
    .selectFrom('projects')
    .selectAll()
    .where('id', '=', projectId)
    .executeTakeFirst();
  if (!project) throw notFound('Project');
  const member = await ctx.db
    .selectFrom('project_members')
    .select('role')
    .where('project_id', '=', projectId)
    .where('user_id', '=', user.id)
    .executeTakeFirst();
  const access: ProjectAccess = {
    memberRole: (member?.role as ProjectRole | undefined) ?? null,
    archived: project.status === 'archived',
  };
  const actor = actorOf(user);
  if (!projectRoleOf(actor, access)) throw notFound('Project');
  return { project, access, actor };
}

async function counts(ctx: Ctx, ids: string[]) {
  if (!ids.length) return new Map<string, { proofs: number; members: number }>();
  const proofs = await ctx.db
    .selectFrom('proofs')
    .select(['project_id', (eb) => eb.fn.countAll<number>().as('n')])
    .where('project_id', 'in', ids)
    .groupBy('project_id')
    .execute();
  const members = await ctx.db
    .selectFrom('project_members')
    .select(['project_id', (eb) => eb.fn.countAll<number>().as('n')])
    .where('project_id', 'in', ids)
    .groupBy('project_id')
    .execute();
  const out = new Map<string, { proofs: number; members: number }>();
  for (const id of ids) out.set(id, { proofs: 0, members: 0 });
  for (const r of proofs) out.get(r.project_id)!.proofs = Number(r.n);
  for (const r of members) out.get(r.project_id)!.members = Number(r.n);
  return out;
}

export function toProject(
  row: ProjectsTable,
  myRole: ProjectRole,
  c: { proofs: number; members: number },
): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    client: row.client ?? '',
    status: row.status as Project['status'],
    dueAt: row.due_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
    myRole,
    proofCount: c.proofs,
    memberCount: c.members,
    chatConnected: !!row.chat_webhook_url_enc,
    defaultTemplateId: row.default_template_id,
    legalHold: !!Number(row.legal_hold),
    lastActivityAt: row.last_activity_at ?? row.created_at,
  };
}

export async function listProjects(ctx: Ctx, user: UsersTable): Promise<Project[]> {
  const actor = actorOf(user);
  let q = ctx.db
    .selectFrom('projects')
    .leftJoin('project_members as me', (j) =>
      j.onRef('me.project_id', '=', 'projects.id').on('me.user_id', '=', user.id),
    )
    .selectAll('projects')
    .select('me.role as member_role')
    .orderBy('projects.created_at', 'desc');
  if (!isOrgAdmin(user)) q = q.where('me.user_id', '=', user.id);
  const rows = await q.execute();
  const c = await counts(
    ctx,
    rows.map((r) => r.id),
  );
  return rows.map((r) => {
    const { member_role, ...row } = r;
    const role = projectRoleOf(actor, {
      memberRole: (member_role as ProjectRole | null) ?? null,
      archived: row.status === 'archived',
    })!;
    return toProject(row, role, c.get(row.id)!);
  });
}

export async function getProject(ctx: Ctx, pc: ProjectContext): Promise<Project> {
  const c = await counts(ctx, [pc.project.id]);
  return toProject(pc.project, projectRoleOf(pc.actor, pc.access)!, c.get(pc.project.id)!);
}

/** Publish a project change. The wire form omits the per-person role. */
export async function publishProject(
  ctx: Ctx,
  projectId: string,
  type: 'project.created' | 'project.updated',
) {
  const row = await ctx.db
    .selectFrom('projects')
    .selectAll()
    .where('id', '=', projectId)
    .executeTakeFirstOrThrow();
  const c = await counts(ctx, [projectId]);
  const { myRole: _omit, ...project } = toProject(row, 'viewer', c.get(projectId)!);
  await publishToProject(ctx, projectId, type, { project });
}

export async function listMembers(ctx: Ctx, projectId: string): Promise<ProjectMember[]> {
  const rows = await ctx.db
    .selectFrom('project_members')
    .selectAll()
    .where('project_id', '=', projectId)
    .orderBy('created_at')
    .execute();
  return rows.map((r) => ({
    userId: r.user_id,
    role: r.role as ProjectRole,
    createdAt: r.created_at,
  }));
}

export const toFolder = (r: FoldersTable): Folder => ({
  id: r.id,
  projectId: r.project_id,
  parentId: r.parent_id,
  name: r.name,
  position: r.position,
  createdAt: r.created_at,
});

export async function folderIn(ctx: Ctx, projectId: string, folderId: string) {
  const f = await ctx.db
    .selectFrom('folders')
    .selectAll()
    .where('id', '=', folderId)
    .where('project_id', '=', projectId)
    .executeTakeFirst();
  if (!f) throw notFound('Folder');
  return f;
}

/** True when `candidate` is `folderId` or one of its descendants (prevents cycles on move). */
export async function isSelfOrDescendant(ctx: Ctx, folderId: string, candidate: string) {
  let cur: string | null = candidate;
  for (let i = 0; cur && i < 1000; i++) {
    if (cur === folderId) return true;
    const row: { parent_id: string | null } | undefined = await ctx.db
      .selectFrom('folders')
      .select('parent_id')
      .where('id', '=', cur)
      .executeTakeFirst();
    cur = row?.parent_id ?? null;
  }
  return false;
}
