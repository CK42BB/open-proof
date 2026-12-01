// SPDX-License-Identifier: AGPL-3.0-only
// Wire-format entity types shared by server and clients.

/**
 * Internal account roles. External reviewers are not users: they are a separate
 * principal type (guests, ADR 0010) added in M2.
 */
export type Role = 'owner' | 'admin' | 'member' | 'bot';
export const ROLES: readonly Role[] = ['owner', 'admin', 'member', 'bot'];

/** First-run answer to "What will you review most?" (PRD B-1). Sets workflow and canvas defaults. */
export type ReviewFocus = 'images' | 'documents' | 'video' | 'mixed';
export const REVIEW_FOCUSES: readonly ReviewFocus[] = ['images', 'documents', 'video', 'mixed'];

/** Viewer canvas backgrounds (PRD V-2); values map to `--viewer-*` tokens. */
export type CanvasBackground = 'neutral-gray' | 'dark-gray' | 'black' | 'white' | 'checker';

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  avatarUrl: string | null;
  timezone: string;
  deactivated: boolean;
  isBot: boolean;
  createdAt: string;
}

/** The signed-in user, with private fields. */
export interface Me extends User {
  totpEnabled: boolean;
  hasPassword: boolean;
  preferences: UserPreferences;
}

export interface UserPreferences {
  theme: 'system' | 'light' | 'dark';
  density: 'comfortable' | 'compact';
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  theme: 'system',
  density: 'comfortable',
};

export interface Invite {
  id: string;
  role: Role;
  email: string | null;
  maxUses: number | null;
  uses: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  /** The secret code; only returned once, at creation. */
  code?: string;
  /** Full sign-up URL; only returned once, at creation. */
  url?: string;
}

export interface Session {
  id: string;
  userAgent: string;
  ip: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface AuditEntry {
  id: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: string;
}

export interface OrgSettings {
  name: string;
  /** Restrict invite-less sign-ups (and open invites) to these email domains. Empty = any. */
  allowSignupDomains: string[];
  require2fa: boolean;
  /** Password sign-in off for everyone except the owner (needs OIDC configured). */
  ssoOnly: boolean;
  reviewFocus: ReviewFocus;
  defaultCanvas: CanvasBackground;
  /** The owner asked for the example project during setup (seeded once M1 ships proofs). */
  sampleProjectRequested: boolean;
  maxUploadMb: number;
}

export interface ServerInfo {
  setupRequired: boolean;
  orgName: string;
  version: string;
  sourceUrl: string;
  oidc: { enabled: boolean; label: string };
  ssoOnly: boolean;
  maxUploadMb: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
