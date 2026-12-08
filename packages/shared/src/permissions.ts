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

// ----- Proof-level access for every principal (PRD §8.5, M2) -----
//
// A user reaches a proof through project membership (or the org admin role) or by being a
// participant (an internal reviewer who isn't in the project). A guest reaches it only as a
// participant or through an active share link. Everything a guest may do is decided here.

export type ParticipantRole = 'reviewer' | 'decision_maker' | 'viewer';

export interface ProofGrant {
  principal: 'user' | 'guest';
  /** Users: effective project role (org admins act as managers). Guests: always null. */
  projectRole: ProjectRole | null;
  participantRole: ParticipantRole | null;
  /** The caller owns the proof (uploaded it, or was made its owner). */
  isProofOwner: boolean;
  archived: boolean;
  locked: boolean;
  /** Guests: the share link this session came through, re-read on every request. */
  link: { canComment: boolean; canDownload: boolean; canDecide: boolean } | null;
  /** Guests: they told us who they are (name + email). Invited guests always have. */
  identified: boolean;
  /** Guests: they proved they own the email (sign-in link by email, or a code). */
  verified: boolean;
  /** Guests: verified within the last 24 hours (needed to decide, PRD D-7). */
  recentlyVerified: boolean;
  /** Guests invited with original downloads allowed (off by default, PRD S-6). */
  guestDownload: boolean;
}

const writable = (g: ProofGrant) => !g.archived && !g.locked;
const reviews = (r: ParticipantRole | null) => r === 'reviewer' || r === 'decision_maker';
const contributes = (r: ProjectRole | null) => r === 'manager' || r === 'contributor';

export function canViewProof(g: ProofGrant) {
  if (g.principal === 'user') return g.projectRole !== null || g.participantRole !== null;
  return g.participantRole !== null || g.link !== null;
}

/** Internal threads, internal people and emails, IPs: never for guests. */
export const seesInternal = (g: ProofGrant) => g.principal === 'user' && canViewProof(g);

/** Starting or replying to a thread with the given visibility. */
export function canCommentOn(g: ProofGrant, visibility: 'everyone' | 'internal') {
  if (!canViewProof(g) || !writable(g)) return false;
  if (g.principal === 'user') return contributes(g.projectRole) || reviews(g.participantRole);
  if (visibility === 'internal') return false;
  if (reviews(g.participantRole)) return g.identified;
  return !!g.link?.canComment && g.identified && g.verified;
}

/** Resolve, reopen, move pins, change visibility: internal people who can comment. */
export const canTriageThreads = (g: ProofGrant) =>
  g.principal === 'user' && canCommentOn(g, 'internal');

export function canDownloadSource(g: ProofGrant) {
  if (!canViewProof(g)) return false;
  if (g.principal === 'user') return true;
  return g.guestDownload || !!g.link?.canDownload;
}

/** Send for review, add or remove reviewers, change the rule or due date. */
export function canManageReview(g: ProofGrant) {
  if (g.principal !== 'user' || g.archived) return false;
  return g.projectRole === 'manager' || (g.projectRole === 'contributor' && g.isProofOwner);
}

/** Share links: contributors may create view and comment links; managers any link. */
export function canCreateShareLink(
  g: ProofGrant,
  perms: { canDownload: boolean; canDecide: boolean },
) {
  if (g.principal !== 'user' || g.archived) return false;
  if (g.projectRole === 'manager') return true;
  return g.projectRole === 'contributor' && !perms.canDownload && !perms.canDecide;
}

export const canUnlock = (g: ProofGrant) => g.principal === 'user' && g.projectRole === 'manager';

export type DecideBlocker =
  'not_reviewer' | 'no_active_review' | 'locked' | 'archived' | 'not_verified' | 'verify_again';

/**
 * Why the caller can't decide right now, or null if they can. `isStageReviewer` says whether
 * they're a reviewer of the active stage. Unverified guests can never decide (ADR 0010).
 */
export function decideBlocker(
  g: ProofGrant,
  review: { active: boolean; isStageReviewer: boolean },
): DecideBlocker | null {
  if (g.archived) return 'archived';
  if (g.locked) return 'locked';
  if (!review.active) return 'no_active_review';
  const eligible =
    (review.isStageReviewer && reviews(g.participantRole)) ||
    (g.principal === 'guest' && !!g.link?.canDecide);
  if (!eligible) return 'not_reviewer';
  if (g.principal === 'guest') {
    if (!g.verified) return 'not_verified';
    if (!g.recentlyVerified) return 'verify_again';
  }
  return null;
}

/** Edit your own live comment while you can still comment in that conversation. */
export function canEditOwnComment(
  g: ProofGrant,
  c: { mine: boolean; deleted: boolean },
  visibility: 'everyone' | 'internal',
) {
  return c.mine && !c.deleted && canCommentOn(g, visibility);
}

/** Delete your own comment; org admins (internal, `orgAdmin`) may delete any (PRD A-8). */
export function canDeleteCommentAs(
  g: ProofGrant,
  c: { mine: boolean; deleted: boolean },
  visibility: 'everyone' | 'internal',
  orgAdmin: boolean,
) {
  if (c.deleted) return false;
  if (orgAdmin && g.principal === 'user') return true;
  return c.mine && canCommentOn(g, visibility);
}

// ----- Workflow and compliance (M4) -----

/** Record a decision a reviewer gave by phone or email (PRD D-10): whoever runs the review. */
export const canDecideOnBehalf = (g: ProofGrant) => canManageReview(g) && !g.locked;

/** Lock an approved proof by hand (D-12); unlocking is canUnlock. Managers only, like unlock. */
export const canLock = (g: ProofGrant) =>
  g.principal === 'user' && g.projectRole === 'manager' && !g.archived && !g.locked;

/** The activity timeline and approval certificates show internal detail: internal people only. */
export const canViewActivity = (g: ProofGrant) => seesInternal(g);
export const canCertify = (g: ProofGrant) => seesInternal(g);

/** Org templates and labels belong to admins; project templates to the project's managers. */
export const canManageOrgTemplates = (a: Actor) => isAdmin(a);
export const canManageLabels = (a: Actor) => isAdmin(a);
export const canManageProjectTemplates = (a: Actor, p: ProjectAccess) =>
  !p.archived && canManageProject(a, p);

/** Labelling a proof is editing project content. */
export const canLabelProof = (a: Actor, p: ProjectAccess) => canEditProjectContent(a, p);

// ----- API tokens (PRD I-3, ADR 0015) -----

/**
 * What an API token may do. `decisions:write` isn't in the PRD's list: without it, any token
 * that can upload could also approve. Session sign-ins have every scope.
 */
export const API_SCOPES = [
  'proofs:read',
  'proofs:write',
  'comments:write',
  'decisions:read',
  'decisions:write',
  'admin',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/** Does a token with `held` scopes satisfy a route that needs `required`? */
export function tokenAllows(held: readonly string[], required: ApiScope) {
  if (held.includes('admin') || held.includes(required)) return true;
  if (required === 'proofs:read') return held.includes('proofs:write');
  if (required === 'decisions:read') return held.includes('decisions:write');
  return false;
}

/** Scopes a person may put on a token they create (for themselves or for a bot). */
export function canGrantScopes(a: Actor, scopes: readonly ApiScope[], forBot: boolean) {
  if (!active(a) || isBot(a)) return false;
  if (forBot && !isAdmin(a)) return false;
  // Bots never hold `admin`: a leaked bot token must not be able to change the org.
  if (scopes.includes('admin')) return !forBot && isAdmin(a);
  return true;
}
