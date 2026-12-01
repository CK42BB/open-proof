// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { CreateInviteInput, LoginInput, SetupInput, UpdateOrgSettingsInput } from './schemas.js';

describe('schemas', () => {
  it('normalizes emails and applies setup defaults', () => {
    const r = SetupInput.parse({
      orgName: ' Harrow Studio ',
      email: ' Owner@Harrow.TEST ',
      displayName: 'Olive',
      password: 'correct-horse-battery',
    });
    expect(r.email).toBe('owner@harrow.test');
    expect(r.orgName).toBe('Harrow Studio');
    expect(r.reviewFocus).toBe('mixed');
    expect(r.sampleProject).toBe(true);
  });
  it('rejects short passwords with a readable message', () => {
    const r = SetupInput.safeParse({
      orgName: 'x',
      email: 'a@b.test',
      displayName: 'x',
      password: 'short',
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/at least 10/);
  });
  it('lowercases the login email', () => {
    expect(LoginInput.parse({ email: 'A@B.TEST', password: 'x' }).email).toBe('a@b.test');
  });
  it('never invites owners', () => {
    expect(CreateInviteInput.safeParse({ role: 'owner' }).success).toBe(false);
    expect(CreateInviteInput.parse({}).role).toBe('member');
  });
  it('validates signup domains', () => {
    expect(UpdateOrgSettingsInput.safeParse({ allowSignupDomains: ['harrow.test'] }).success).toBe(
      true,
    );
    expect(UpdateOrgSettingsInput.safeParse({ allowSignupDomains: ['not a domain'] }).success).toBe(
      false,
    );
  });
});

describe('enums stay in step with the entity constants', () => {
  it('review focus and roles', async () => {
    const { REVIEW_FOCUSES, ROLES } = await import('./entities.js');
    const { reviewFocus, role } = await import('./schemas.js');
    expect(reviewFocus.options).toEqual([...REVIEW_FOCUSES]);
    expect(role.options).toEqual([...ROLES]);
  });
});
