// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  canChangeRole,
  canGrantScopes,
  tokenAllows,
  canDeactivate,
  canInvite,
  canManageSettings,
  canViewAudit,
  isAdmin,
  isBot,
  isOwner,
  type Actor,
} from './permissions.js';

const owner: Actor = { id: 'o', role: 'owner' };
const owner2: Actor = { id: 'o2', role: 'owner' };
const admin: Actor = { id: 'a', role: 'admin' };
const admin2: Actor = { id: 'a2', role: 'admin' };
const member: Actor = { id: 'm', role: 'member' };
const bot: Actor = { id: 'b', role: 'bot' };
const exAdmin: Actor = { id: 'x', role: 'admin', deactivated: true };

describe('role predicates', () => {
  it('treat deactivated accounts as powerless', () => {
    expect(isAdmin(exAdmin)).toBe(false);
    expect(isOwner({ ...owner, deactivated: true })).toBe(false);
  });
  it('rank roles', () => {
    expect([owner, admin, member, bot].map(isAdmin)).toEqual([true, true, false, false]);
    expect([owner, admin].map(isOwner)).toEqual([true, false]);
    expect([bot, member].map(isBot)).toEqual([true, false]);
  });
});

describe('canInvite', () => {
  it('lets admins invite members and admins, never owners or bots', () => {
    expect(canInvite(admin, 'member')).toBe(true);
    expect(canInvite(owner, 'admin')).toBe(true);
    expect(canInvite(owner, 'owner')).toBe(false);
    expect(canInvite(owner, 'bot')).toBe(false);
  });
  it('refuses members and deactivated admins', () => {
    expect(canInvite(member, 'member')).toBe(false);
    expect(canInvite(exAdmin, 'member')).toBe(false);
  });
});

describe('canChangeRole', () => {
  it('never allows changing your own role', () => {
    expect(canChangeRole(owner, owner, 'member')).toBe(false);
  });
  it('requires an admin', () => {
    expect(canChangeRole(member, admin, 'member')).toBe(false);
  });
  it('never turns people into bots or bots into people', () => {
    expect(canChangeRole(owner, member, 'bot')).toBe(false);
    expect(canChangeRole(owner, bot, 'member')).toBe(false);
  });
  it('reserves the owner role for owners', () => {
    expect(canChangeRole(admin, member, 'owner')).toBe(false);
    expect(canChangeRole(admin, owner, 'member')).toBe(false);
    expect(canChangeRole(owner, member, 'owner')).toBe(true);
    expect(canChangeRole(owner, owner2, 'admin')).toBe(true);
  });
  it('lets admins move people between member and admin', () => {
    expect(canChangeRole(admin, member, 'admin')).toBe(true);
    expect(canChangeRole(admin, admin2, 'member')).toBe(true);
  });
});

describe('canDeactivate', () => {
  it('follows the role-change rule', () => {
    expect(canDeactivate(admin, admin)).toBe(false);
    expect(canDeactivate(member, admin)).toBe(false);
    expect(canDeactivate(admin, owner)).toBe(false);
    expect(canDeactivate(owner, owner2)).toBe(true);
    expect(canDeactivate(admin, member)).toBe(true);
  });
});

describe('admin-only areas', () => {
  it('settings and audit need an admin', () => {
    expect(canManageSettings(admin)).toBe(true);
    expect(canManageSettings(member)).toBe(false);
    expect(canViewAudit(owner)).toBe(true);
    expect(canViewAudit(bot)).toBe(false);
  });
});

describe('API token scopes', () => {
  it('admin satisfies everything; exact scopes satisfy themselves', () => {
    expect(tokenAllows(['admin'], 'decisions:write')).toBe(true);
    expect(tokenAllows(['comments:write'], 'comments:write')).toBe(true);
    expect(tokenAllows([], 'proofs:read')).toBe(false);
  });
  it('write implies read for proofs and decisions only', () => {
    expect(tokenAllows(['proofs:write'], 'proofs:read')).toBe(true);
    expect(tokenAllows(['proofs:read'], 'proofs:write')).toBe(false);
    expect(tokenAllows(['decisions:write'], 'decisions:read')).toBe(true);
    expect(tokenAllows(['proofs:write'], 'decisions:read')).toBe(false);
    expect(tokenAllows(['comments:write'], 'proofs:read')).toBe(false);
  });
  it('who may grant which scopes', () => {
    expect(canGrantScopes(member, ['proofs:read', 'comments:write'], false)).toBe(true);
    expect(canGrantScopes(member, ['admin'], false)).toBe(false);
    expect(canGrantScopes(admin, ['admin'], false)).toBe(true);
    expect(canGrantScopes(admin, ['proofs:write'], true)).toBe(true);
    expect(canGrantScopes(admin, ['admin'], true)).toBe(false);
    expect(canGrantScopes(member, ['proofs:read'], true)).toBe(false);
    expect(canGrantScopes(bot, ['proofs:read'], false)).toBe(false);
    expect(canGrantScopes(exAdmin, ['proofs:read'], false)).toBe(false);
  });
});
