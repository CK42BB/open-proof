// SPDX-License-Identifier: AGPL-3.0-only
// Pure authorization rules (100% branch coverage required). The server is the authority;
// clients use these to hide UI. Project rules follow PRD §8.5; guest rules arrive in M2.
import type { ProjectRole, Role } from './entities.js';

export interface Actor {
  id: string;
  role: Role;
  deactivated?: boolean;
}

const active = (a: Actor) => !a.deactivated;
export const isOwner = (a: Actor) => active(a) && a.role === 'owner';
export const isAdmin = (a: Actor) => active(a) && (a.role === 'owner' || a.role === 'admin');
export const isBot = (a: Actor) => a.role === 'bot';

/** Admins invite members and admins. Only the owner role is never handed out by invite. */
export function canInvite(a: Actor, role: Role) {
  if (!isAdmin(a)) return false;
  return role === 'member' || role === 'admin';
}

/**
 * Role changes: admins manage members and admins; only an owner can grant or remove
 * the owner role. Nobody changes their own role (prevents locking the org out).
 */
export function canChangeRole(a: Actor, target: Actor, newRole: Role) {
  if (a.id === target.id || !isAdmin(a)) return false;
  if (newRole === 'bot' || target.role === 'bot') return false;
  if (target.role === 'owner' || newRole === 'owner') return isOwner(a);
  return true;
}

/** Deactivation follows the same rule as role changes on the target's current role. */
export function canDeactivate(a: Actor, target: Actor) {
  if (a.id === target.id || !isAdmin(a)) return false;
  if (target.role === 'owner') return isOwner(a);
  return true;
}

export const canManageSettings = (a: Actor) => isAdmin(a);
export const canViewAudit = (a: Actor) => isAdmin(a);

// ----- Projects, proofs and comments (PRD §8.5) -----

/** What the caller knows about a project: their membership role (if any) and its state. */
export interface ProjectAccess {
  memberRole: ProjectRole | null;
  archived: boolean;
}

/** Effective project role: org owners and admins act as managers of every project. */
export function projectRoleOf(a: Actor, p: ProjectAccess): ProjectRole | null {
  if (!active(a)) return null;
  if (isAdmin(a)) return 'manager';
  return p.memberRole;
}

/** Any active person can start a project (they become its manager). Bots can't. */
export const canCreateProject = (a: Actor) => active(a) && !isBot(a);

export const canViewProject = (a: Actor, p: ProjectAccess) => projectRoleOf(a, p) !== null;

/** Rename, members, archive and delete. Allowed on archived projects so they can be restored. */
export const canManageProject = (a: Actor, p: ProjectAccess) => projectRoleOf(a, p) === 'manager';

/** Folders, proofs and new versions. Archived projects are read-only. */
export function canEditProjectContent(a: Actor, p: ProjectAccess) {
  if (p.archived) return false;
  const r = projectRoleOf(a, p);
  return r === 'manager' || r === 'contributor';
}

/** Commenting (everyone or internal), replying and resolving. Project viewers only read. */
export const canComment = (a: Actor, p: ProjectAccess) => canEditProjectContent(a, p);

/** Original files: every internal person who can see the project. */
export const canDownloadOriginal = (a: Actor, p: ProjectAccess) => canViewProject(a, p);

/** Authors edit their own live comments. */
export function canEditComment(
  a: Actor,
  c: { authorId: string; deleted: boolean },
  p: ProjectAccess,
) {
  return !c.deleted && c.authorId === a.id && canComment(a, p);
}

/** Authors delete their own comments; org admins can delete any comment (PRD A-8). */
export function canDeleteComment(
  a: Actor,
  c: { authorId: string; deleted: boolean },
  p: ProjectAccess,
) {
  if (c.deleted) return false;
  if (isAdmin(a)) return true;
  return c.authorId === a.id && canComment(a, p);
}

/** Moving a pin or changing visibility: the thread's author or a project manager. */
export function canEditThread(a: Actor, t: { authorId: string }, p: ProjectAccess) {
  if (!canComment(a, p)) return false;
  return t.authorId === a.id || projectRoleOf(a, p) === 'manager';
}

/** Choosing what to carry onto a new version: its uploader or a project manager. */
export function canCarryForward(a: Actor, v: { uploadedBy: string }, p: ProjectAccess) {
  if (!canEditProjectContent(a, p)) return false;
  return v.uploadedBy === a.id || projectRoleOf(a, p) === 'manager';
}
