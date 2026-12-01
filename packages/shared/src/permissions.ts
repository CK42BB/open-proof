// SPDX-License-Identifier: AGPL-3.0-only
// Pure authorization rules (100% branch coverage required). The server is the authority;
// clients use these to hide UI. Proof's project/proof/guest rules (PRD §8.5) land here in M1–M2.
import type { Role } from './entities.js';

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
