// SPDX-License-Identifier: AGPL-3.0-only
// Per-proof access for any caller (PRD §8.5). Users reach a proof through the project (or the
// org admin role) or as an internal reviewer; guests as participants or through an active
// share link. The result is a ProofGrant that the pure rules in permissions.ts decide on.
// Anything the caller can't see is a 404: existence is a secret.
import {
  canViewProof,
  projectRoleOf,
  type ParticipantRole,
  type ProjectAccess,
  type ProjectRole,
  type ProofGrant,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type {
  ParticipantsTable,
  ProjectsTable,
  ProofsTable,
  ProofVersionsTable,
  ShareLinksTable,
} from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import type { GuestPrincipal, Principal } from '../../lib/principal.js';
import { actorOf } from '../projects/service.js';
import { recentlyVerified } from '../sharing/sessions.js';

export interface ProofAccess {
  principal: Principal;
  proof: ProofsTable;
  project: ProjectsTable;
  grant: ProofGrant;
  participant: ParticipantsTable | null;
  /** Users only: the project-level view the M1 rules use. */
  projectAccess: ProjectAccess | null;
}

export interface VersionAccess extends ProofAccess {
  version: ProofVersionsTable;
}

/** Folder ids in a project that sit under (or are) `folderId`. */
export async function folderSubtree(ctx: Ctx, projectId: string, folderId: string) {
  const folders = await ctx.db
    .selectFrom('folders')
    .select(['id', 'parent_id'])
    .where('project_id', '=', projectId)
    .execute();
  const out = new Set<string>([folderId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of folders)
      if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
  }
  return out;
}

/** Does this share link cover this proof right now? (Moving a proof out removes access.) */
export async function linkCovers(ctx: Ctx, link: ShareLinksTable, proof: ProofsTable) {
  if (link.project_id !== proof.project_id) return false;
  if (link.target_type === 'proof') return link.target_id === proof.id;
  if (!proof.folder_id) return false;
  return (await folderSubtree(ctx, link.project_id, link.target_id)).has(proof.folder_id);
}

/** Proof ids a share link covers. */
export async function linkProofIds(ctx: Ctx, link: ShareLinksTable): Promise<string[]> {
  if (link.target_type === 'proof') {
    const p = await ctx.db
      .selectFrom('proofs')
      .select('id')
      .where('id', '=', link.target_id)
      .where('project_id', '=', link.project_id)
      .executeTakeFirst();
    return p ? [p.id] : [];
  }
  const folders = [...(await folderSubtree(ctx, link.project_id, link.target_id))];
  const rows = await ctx.db
    .selectFrom('proofs')
    .select('id')
    .where('project_id', '=', link.project_id)
    .where('folder_id', 'in', folders)
    .execute();
  return rows.map((r) => r.id);
}

/** Every proof a guest session can open right now. */
export async function guestProofIds(ctx: Ctx, g: GuestPrincipal): Promise<string[]> {
  const ids = new Set<string>();
  if (g.guest) {
    const rows = await ctx.db
      .selectFrom('participants')
      .select('proof_id')
      .where('principal_type', '=', 'guest')
      .where('principal_id', '=', g.guest.id)
      .execute();
    for (const r of rows) ids.add(r.proof_id);
  }
  if (g.link) for (const id of await linkProofIds(ctx, g.link)) ids.add(id);
  return [...ids];
}

async function participantOf(ctx: Ctx, proofId: string, type: string, id: string) {
  return (
    (await ctx.db
      .selectFrom('participants')
      .selectAll()
      .where('proof_id', '=', proofId)
      .where('principal_type', '=', type)
      .where('principal_id', '=', id)
      .executeTakeFirst()) ?? null
  );
}

/** Build the grant for a loaded proof. Doesn't throw; check canViewProof on the result. */
export async function grantFor(
  ctx: Ctx,
  principal: Principal,
  proof: ProofsTable,
  project: ProjectsTable,
): Promise<Omit<ProofAccess, 'proof' | 'project'>> {
  const archived = project.status === 'archived';
  const locked = !!proof.locked_at;
  if (principal.type === 'user') {
    const member = await ctx.db
      .selectFrom('project_members')
      .select('role')
      .where('project_id', '=', project.id)
      .where('user_id', '=', principal.user.id)
      .executeTakeFirst();
    const projectAccess: ProjectAccess = {
      memberRole: (member?.role as ProjectRole | undefined) ?? null,
      archived,
    };
    const deactivated = !!principal.user.deactivated_at;
    const participant = deactivated
      ? null
      : await participantOf(ctx, proof.id, 'user', principal.user.id);
    return {
      principal,
      projectAccess,
      participant,
      grant: {
        principal: 'user',
        projectRole: projectRoleOf(actorOf(principal.user), projectAccess),
        participantRole: (participant?.role as ParticipantRole | undefined) ?? null,
        isProofOwner: proof.owner_id === principal.user.id,
        archived,
        locked,
        link: null,
        identified: true,
        verified: true,
        recentlyVerified: true,
        guestDownload: false,
      },
    };
  }
  const participant = principal.guest
    ? await participantOf(ctx, proof.id, 'guest', principal.guest.id)
    : null;
  const link =
    principal.link && (await linkCovers(ctx, principal.link, proof)) ? principal.link : null;
  const verified = !!principal.session.verified_at && !!principal.guest;
  return {
    principal,
    projectAccess: null,
    participant,
    grant: {
      principal: 'guest',
      projectRole: null,
      participantRole: (participant?.role as ParticipantRole | undefined) ?? null,
      isProofOwner: false,
      // Guests never see archived projects.
      archived,
      locked,
      link: link
        ? {
            canComment: !!link.can_comment,
            canDownload: !!link.can_download,
            canDecide: !!link.can_decide,
          }
        : null,
      identified: !!principal.guest,
      verified,
      recentlyVerified: verified && recentlyVerified(principal),
      guestDownload: !!participant?.allow_download,
    },
  };
}

/** The proof and the caller's grant, or 404. */
export async function proofAccess(
  ctx: Ctx,
  principal: Principal,
  proofId: string,
): Promise<ProofAccess> {
  const row = await ctx.db
    .selectFrom('proofs')
    .innerJoin('projects', 'projects.id', 'proofs.project_id')
    .selectAll('proofs')
    .select([
      'projects.name as project_name',
      'projects.description as project_description',
      'projects.status as project_status',
      'projects.due_at as project_due_at',
      'projects.created_by as project_created_by',
      'projects.created_at as project_created_at',
      'projects.archived_at as project_archived_at',
      'projects.chat_webhook_url_enc as project_chat',
      'projects.default_template_id as project_template',
      'projects.legal_hold as project_hold',
      'projects.last_activity_at as project_activity',
      'projects.client as project_client',
    ])
    .where('proofs.id', '=', proofId)
    .executeTakeFirst();
  if (!row) throw notFound('Proof');
  const {
    project_name,
    project_description,
    project_status,
    project_due_at,
    project_created_by,
    project_created_at,
    project_archived_at,
    project_chat,
    project_template,
    project_hold,
    project_activity,
    project_client,
    ...proof
  } = row;
  const project: ProjectsTable = {
    id: proof.project_id,
    name: project_name,
    description: project_description,
    status: project_status,
    due_at: project_due_at,
    created_by: project_created_by,
    created_at: project_created_at,
    archived_at: project_archived_at,
    chat_webhook_url_enc: project_chat,
    default_template_id: project_template,
    legal_hold: project_hold,
    last_activity_at: project_activity,
    client: project_client,
  };
  const rest = await grantFor(ctx, principal, proof, project);
  if (!canViewProof(rest.grant)) throw notFound('Proof');
  // Guests never reach proofs in archived projects.
  if (principal.type === 'guest' && rest.grant.archived) throw notFound('Proof');
  return { ...rest, proof, project };
}

export async function versionAccess(
  ctx: Ctx,
  principal: Principal,
  versionId: string,
): Promise<VersionAccess> {
  const version = await ctx.db
    .selectFrom('proof_versions')
    .selectAll()
    .where('id', '=', versionId)
    .executeTakeFirst();
  if (!version) throw notFound('Version');
  const pa = await proofAccess(ctx, principal, version.proof_id).catch(() => {
    throw notFound('Version');
  });
  return { ...pa, version };
}
