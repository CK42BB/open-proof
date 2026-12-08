// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { ProjectRole } from './entities.js';
import {
  canCarryForward,
  canComment,
  canCreateProject,
  canDeleteComment,
  canDownloadOriginal,
  canEditComment,
  canEditProjectContent,
  canEditThread,
  canLabelProof,
  canManageLabels,
  canManageOrgTemplates,
  canManageProjectTemplates,
  canManageProject,
  canViewProject,
  projectRoleOf,
  type Actor,
  type ProjectAccess,
} from './permissions.js';

const admin: Actor = { id: 'a', role: 'admin' };
const member: Actor = { id: 'm', role: 'member' };
const other: Actor = { id: 'o', role: 'member' };
const bot: Actor = { id: 'b', role: 'bot' };
const gone: Actor = { id: 'm', role: 'member', deactivated: true };

const as = (memberRole: ProjectRole | null, archived = false): ProjectAccess => ({
  memberRole,
  archived,
});

describe('project roles', () => {
  it('make org admins managers everywhere and ignore deactivated accounts', () => {
    expect(projectRoleOf(admin, as(null))).toBe('manager');
    expect(projectRoleOf(member, as('viewer'))).toBe('viewer');
    expect(projectRoleOf(member, as(null))).toBeNull();
    expect(projectRoleOf(gone, as('manager'))).toBeNull();
  });

  it('let people but not bots create projects', () => {
    expect(canCreateProject(member)).toBe(true);
    expect(canCreateProject(bot)).toBe(false);
    expect(canCreateProject(gone)).toBe(false);
  });

  it('hide projects from non-members', () => {
    expect(canViewProject(member, as(null))).toBe(false);
    expect(canViewProject(member, as('viewer'))).toBe(true);
    expect(canDownloadOriginal(member, as('viewer'))).toBe(true);
    expect(canDownloadOriginal(member, as(null))).toBe(false);
  });

  it('reserve management for managers, even when archived', () => {
    expect(canManageProject(member, as('manager', true))).toBe(true);
    expect(canManageProject(member, as('contributor'))).toBe(false);
  });

  it('let managers and contributors edit content and comment, not viewers', () => {
    for (const [role, ok] of [
      ['manager', true],
      ['contributor', true],
      ['viewer', false],
      [null, false],
    ] as const) {
      expect(canEditProjectContent(member, as(role))).toBe(ok);
      expect(canComment(member, as(role))).toBe(ok);
    }
  });

  it('make archived projects read-only', () => {
    expect(canEditProjectContent(admin, as(null, true))).toBe(false);
    expect(canComment(member, as('manager', true))).toBe(false);
  });
});

describe('comments and threads', () => {
  const mine = { authorId: 'm', deleted: false };
  const theirs = { authorId: 'o', deleted: false };
  const deleted = { authorId: 'm', deleted: true };

  it('let authors edit their own live comments', () => {
    expect(canEditComment(member, mine, as('contributor'))).toBe(true);
    expect(canEditComment(member, theirs, as('contributor'))).toBe(false);
    expect(canEditComment(member, deleted, as('contributor'))).toBe(false);
    expect(canEditComment(member, mine, as('viewer'))).toBe(false);
  });

  it('let authors delete their own, and admins delete any', () => {
    expect(canDeleteComment(member, mine, as('contributor'))).toBe(true);
    expect(canDeleteComment(member, theirs, as('manager'))).toBe(false);
    expect(canDeleteComment(admin, theirs, as(null, true))).toBe(true);
    expect(canDeleteComment(admin, deleted, as(null))).toBe(false);
    expect(canDeleteComment(member, mine, as('viewer'))).toBe(false);
  });

  it('let the author or a manager move a thread', () => {
    expect(canEditThread(member, { authorId: 'm' }, as('contributor'))).toBe(true);
    expect(canEditThread(member, { authorId: 'o' }, as('contributor'))).toBe(false);
    expect(canEditThread(member, { authorId: 'o' }, as('manager'))).toBe(true);
    expect(canEditThread(other, { authorId: 'o' }, as('viewer'))).toBe(false);
  });

  it('let the uploader or a manager carry threads forward', () => {
    expect(canCarryForward(member, { uploadedBy: 'm' }, as('contributor'))).toBe(true);
    expect(canCarryForward(member, { uploadedBy: 'o' }, as('contributor'))).toBe(false);
    expect(canCarryForward(member, { uploadedBy: 'o' }, as('manager'))).toBe(true);
    expect(canCarryForward(member, { uploadedBy: 'm' }, as('viewer'))).toBe(false);
  });
});

describe('templates and labels', () => {
  it('org templates and labels are for admins', () => {
    expect(canManageOrgTemplates(admin)).toBe(true);
    expect(canManageOrgTemplates(member)).toBe(false);
    expect(canManageLabels(admin)).toBe(true);
    expect(canManageLabels(member)).toBe(false);
  });

  it('project templates are for managers of active projects', () => {
    expect(canManageProjectTemplates(member, as('manager'))).toBe(true);
    expect(canManageProjectTemplates(member, as('manager', true))).toBe(false);
    expect(canManageProjectTemplates(member, as('contributor'))).toBe(false);
  });

  it('contributors label proofs', () => {
    expect(canLabelProof(member, as('contributor'))).toBe(true);
    expect(canLabelProof(member, as('viewer'))).toBe(false);
  });
});
