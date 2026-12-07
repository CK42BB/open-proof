// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  canCertify,
  canCommentOn,
  canDecideOnBehalf,
  canLock,
  canViewActivity,
  canDeleteCommentAs,
  canEditOwnComment,
  canCreateShareLink,
  canDownloadSource,
  canManageReview,
  canTriageThreads,
  canUnlock,
  canViewProof,
  decideBlocker,
  seesInternal,
  type ProofGrant,
} from './permissions.js';

const user = (over: Partial<ProofGrant> = {}): ProofGrant => ({
  principal: 'user',
  projectRole: 'contributor',
  participantRole: null,
  isProofOwner: false,
  archived: false,
  locked: false,
  link: null,
  identified: true,
  verified: true,
  recentlyVerified: true,
  guestDownload: false,
  ...over,
});
const guest = (over: Partial<ProofGrant> = {}): ProofGrant =>
  user({ principal: 'guest', projectRole: null, participantRole: 'reviewer', ...over });
const link = (over: Partial<NonNullable<ProofGrant['link']>> = {}) => ({
  canComment: false,
  canDownload: false,
  canDecide: false,
  ...over,
});

describe('viewing', () => {
  it('users via the project or as reviewers; guests as participants or via a link', () => {
    expect(canViewProof(user())).toBe(true);
    expect(canViewProof(user({ projectRole: null, participantRole: 'reviewer' }))).toBe(true);
    expect(canViewProof(user({ projectRole: null }))).toBe(false);
    expect(canViewProof(guest())).toBe(true);
    expect(canViewProof(guest({ participantRole: null, link: link() }))).toBe(true);
    expect(canViewProof(guest({ participantRole: null }))).toBe(false);
  });

  it('only internal people see internal content', () => {
    expect(seesInternal(user())).toBe(true);
    expect(seesInternal(user({ projectRole: null }))).toBe(false);
    expect(seesInternal(guest())).toBe(false);
  });
});

describe('commenting', () => {
  it('users: contributors, managers and reviewers; not project viewers', () => {
    expect(canCommentOn(user(), 'internal')).toBe(true);
    expect(canCommentOn(user({ projectRole: 'manager' }), 'everyone')).toBe(true);
    expect(canCommentOn(user({ projectRole: 'viewer' }), 'everyone')).toBe(false);
    expect(
      canCommentOn(user({ projectRole: 'viewer', participantRole: 'decision_maker' }), 'internal'),
    ).toBe(true);
    expect(canCommentOn(user({ projectRole: null, participantRole: 'viewer' }), 'everyone')).toBe(
      false,
    );
  });

  it('nobody comments on archived or locked proofs, or ones they cannot see', () => {
    expect(canCommentOn(user({ archived: true }), 'everyone')).toBe(false);
    expect(canCommentOn(user({ locked: true }), 'everyone')).toBe(false);
    expect(canCommentOn(user({ projectRole: null }), 'everyone')).toBe(false);
  });

  it('guests: never internal; invited reviewers once identified; link visitors when verified', () => {
    expect(canCommentOn(guest(), 'internal')).toBe(false);
    expect(canCommentOn(guest(), 'everyone')).toBe(true);
    expect(canCommentOn(guest({ identified: false }), 'everyone')).toBe(false);
    expect(canCommentOn(guest({ participantRole: 'viewer' }), 'everyone')).toBe(false);
    const visitor = guest({ participantRole: null, link: link({ canComment: true }) });
    expect(canCommentOn(visitor, 'everyone')).toBe(true);
    expect(canCommentOn({ ...visitor, verified: false }, 'everyone')).toBe(false);
    expect(canCommentOn({ ...visitor, identified: false }, 'everyone')).toBe(false);
    expect(canCommentOn({ ...visitor, link: link() }, 'everyone')).toBe(false);
  });

  it('triage (resolve, move, visibility) is internal only', () => {
    expect(canTriageThreads(user())).toBe(true);
    expect(canTriageThreads(user({ projectRole: 'viewer' }))).toBe(false);
    expect(canTriageThreads(guest())).toBe(false);
  });
});

describe('downloads', () => {
  it('internal people always; guests only when allowed', () => {
    expect(canDownloadSource(user({ projectRole: 'viewer' }))).toBe(true);
    expect(canDownloadSource(user({ projectRole: null }))).toBe(false);
    expect(canDownloadSource(guest())).toBe(false);
    expect(canDownloadSource(guest({ guestDownload: true }))).toBe(true);
    expect(
      canDownloadSource(guest({ participantRole: null, link: link({ canDownload: true }) })),
    ).toBe(true);
  });
});

describe('managing a review and sharing', () => {
  it('managers, and contributors who own the proof', () => {
    expect(canManageReview(user({ projectRole: 'manager' }))).toBe(true);
    expect(canManageReview(user({ isProofOwner: true }))).toBe(true);
    expect(canManageReview(user())).toBe(false);
    expect(canManageReview(user({ projectRole: 'manager', archived: true }))).toBe(false);
    expect(canManageReview(guest())).toBe(false);
  });

  it('share links: managers any; contributors view and comment only', () => {
    const plain = { canDownload: false, canDecide: false };
    expect(
      canCreateShareLink(user({ projectRole: 'manager' }), { canDownload: true, canDecide: true }),
    ).toBe(true);
    expect(canCreateShareLink(user(), plain)).toBe(true);
    expect(canCreateShareLink(user(), { canDownload: true, canDecide: false })).toBe(false);
    expect(canCreateShareLink(user(), { canDownload: false, canDecide: true })).toBe(false);
    expect(canCreateShareLink(user({ projectRole: 'viewer' }), plain)).toBe(false);
    expect(canCreateShareLink(user({ archived: true }), plain)).toBe(false);
    expect(canCreateShareLink(guest(), plain)).toBe(false);
  });

  it('only managers unlock', () => {
    expect(canUnlock(user({ projectRole: 'manager' }))).toBe(true);
    expect(canUnlock(user())).toBe(false);
    expect(canUnlock(guest())).toBe(false);
  });
});

describe('deciding', () => {
  const open = { active: true, isStageReviewer: true };
  it('reviewers of the active stage decide', () => {
    expect(decideBlocker(user({ participantRole: 'reviewer' }), open)).toBeNull();
    expect(decideBlocker(guest({ participantRole: 'decision_maker' }), open)).toBeNull();
  });

  it('says why not', () => {
    expect(decideBlocker(user({ participantRole: 'reviewer', archived: true }), open)).toBe(
      'archived',
    );
    expect(decideBlocker(user({ participantRole: 'reviewer', locked: true }), open)).toBe('locked');
    expect(
      decideBlocker(user({ participantRole: 'reviewer' }), {
        active: false,
        isStageReviewer: true,
      }),
    ).toBe('no_active_review');
    expect(
      decideBlocker(user({ participantRole: 'reviewer' }), {
        active: true,
        isStageReviewer: false,
      }),
    ).toBe('not_reviewer');
    expect(decideBlocker(user({ participantRole: 'viewer' }), open)).toBe('not_reviewer');
    expect(decideBlocker(user({ projectRole: 'manager' }), open)).toBe('not_reviewer');
  });

  it('guests must have verified their email, recently', () => {
    expect(decideBlocker(guest({ verified: false }), open)).toBe('not_verified');
    expect(decideBlocker(guest({ recentlyVerified: false }), open)).toBe('verify_again');
  });

  it('share-link visitors decide when the link allows it', () => {
    const visitor = guest({ participantRole: null, link: link({ canDecide: true }) });
    expect(decideBlocker(visitor, { active: true, isStageReviewer: false })).toBeNull();
    expect(
      decideBlocker({ ...visitor, link: link() }, { active: true, isStageReviewer: false }),
    ).toBe('not_reviewer');
  });
});

describe('own comments', () => {
  it('authors edit their live comments while they can comment', () => {
    expect(canEditOwnComment(guest(), { mine: true, deleted: false }, 'everyone')).toBe(true);
    expect(canEditOwnComment(guest(), { mine: false, deleted: false }, 'everyone')).toBe(false);
    expect(canEditOwnComment(guest(), { mine: true, deleted: true }, 'everyone')).toBe(false);
    expect(
      canEditOwnComment(guest({ locked: true }), { mine: true, deleted: false }, 'everyone'),
    ).toBe(false);
  });
  it('authors delete their own; org admins any; nobody deletes twice', () => {
    expect(canDeleteCommentAs(guest(), { mine: true, deleted: false }, 'everyone', false)).toBe(
      true,
    );
    expect(canDeleteCommentAs(guest(), { mine: false, deleted: false }, 'everyone', true)).toBe(
      false,
    );
    expect(canDeleteCommentAs(user(), { mine: false, deleted: false }, 'internal', true)).toBe(
      true,
    );
    expect(canDeleteCommentAs(user(), { mine: false, deleted: false }, 'internal', false)).toBe(
      false,
    );
    expect(canDeleteCommentAs(user(), { mine: true, deleted: true }, 'internal', true)).toBe(false);
  });
});

describe('workflow and compliance', () => {
  it('on-behalf decisions follow review management, never on locked proofs', () => {
    expect(canDecideOnBehalf(user({ projectRole: 'manager' }))).toBe(true);
    expect(canDecideOnBehalf(user({ projectRole: 'manager', locked: true }))).toBe(false);
    expect(canDecideOnBehalf(user())).toBe(false);
    expect(canDecideOnBehalf(guest())).toBe(false);
  });

  it('managers lock unlocked, active proofs', () => {
    expect(canLock(user({ projectRole: 'manager' }))).toBe(true);
    expect(canLock(user({ projectRole: 'manager', locked: true }))).toBe(false);
    expect(canLock(user({ projectRole: 'manager', archived: true }))).toBe(false);
    expect(canLock(user())).toBe(false);
    expect(canLock(guest())).toBe(false);
  });

  it('activity and certificates are internal', () => {
    expect(canViewActivity(user({ projectRole: 'viewer' }))).toBe(true);
    expect(canCertify(user({ projectRole: null, participantRole: 'reviewer' }))).toBe(true);
    expect(canViewActivity(guest())).toBe(false);
    expect(canCertify(user({ projectRole: null }))).toBe(false);
  });
});
