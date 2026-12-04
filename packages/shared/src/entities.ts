// SPDX-License-Identifier: AGPL-3.0-only
// Wire-format entity types shared by server and clients.
import type { Shape } from './geometry.js';
import type { DecideBlocker, ParticipantRole } from './permissions.js';
import type { Decision, Outcome, Rule, StageStatus } from './workflow.js';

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
  /** Email for review requests and mentions, plus a digest of everything else (PRD N-2). */
  emailNotifications: boolean;
  /** Minutes an unread notification waits before it goes into the email digest. */
  emailDelayMinutes: number;
  /** No push or email during these hours (in the user's timezone), PRD N-4. */
  quietHours: { enabled: boolean; start: string; end: string };
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  theme: 'system',
  density: 'comfortable',
  emailNotifications: true,
  emailDelayMinutes: 30,
  quietHours: { enabled: false, start: '19:00', end: '08:00' },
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
  /** Ask "Approve anyway?" when open comments exist (PRD D-11). */
  confirmOpenComments: boolean;
  /** Link to the organization's privacy notice, shown to guests (empty: the built-in text). */
  privacyNoticeUrl: string;
}

export interface ServerInfo {
  setupRequired: boolean;
  orgName: string;
  version: string;
  sourceUrl: string;
  oidc: { enabled: boolean; label: string };
  ssoOnly: boolean;
  maxUploadMb: number;
  /** Outgoing email is configured (sign-in links and codes can be sent). */
  email: boolean;
  /** Public key for Web Push subscriptions; null when the operator hasn't turned push on. */
  vapidPublicKey: string | null;
  privacyNoticeUrl: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

// ----- Proof domain (M1) -----

/** Project-level role (PRD §8.5). Org owners and admins act as managers everywhere. */
export type ProjectRole = 'manager' | 'contributor' | 'viewer';
export const PROJECT_ROLES: readonly ProjectRole[] = ['manager', 'contributor', 'viewer'];

export interface Project {
  id: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  dueAt: string | null;
  createdBy: string;
  createdAt: string;
  archivedAt: string | null;
  /** The caller's effective role (org owners and admins: manager). */
  myRole: ProjectRole;
  proofCount: number;
  memberCount: number;
  /** Review events post to an OpenChat channel (the URL itself is never sent back). */
  chatConnected: boolean;
}

export interface ProjectMember {
  userId: string;
  role: ProjectRole;
  createdAt: string;
}

export interface Folder {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  position: number;
  createdAt: string;
}

export type ProofKind =
  'image' | 'pdf' | 'video' | 'audio' | 'design' | 'document' | 'html' | 'model';
export type ProofStatus =
  'draft' | 'in_review' | 'changes_required' | 'approved_with_changes' | 'approved';

export type RenderStatus =
  'queued' | 'processing' | 'ready' | 'failed' | 'needs_client' | 'needs_binary';

/** Typed render failures (PRD §8.6). Each has a localized, actionable message in the client. */
export type RenderErrorCode =
  | 'unsupported_format'
  | 'ai_no_pdf_compat'
  | 'pdf_encrypted'
  | 'too_many_pixels'
  | 'too_many_pages'
  | 'corrupt'
  | 'timeout'
  | 'crashed'
  | 'internal';
export const RENDER_ERROR_CODES: readonly RenderErrorCode[] = [
  'unsupported_format',
  'ai_no_pdf_compat',
  'pdf_encrypted',
  'too_many_pixels',
  'too_many_pages',
  'corrupt',
  'timeout',
  'crashed',
  'internal',
];

/** How the viewer shows a version. */
export type ViewerKind = 'image' | 'pdf' | 'none';

export interface PageAssets {
  /** Page size in page units: oriented image pixels, or PDF points. */
  w: number;
  h: number;
  /** Raster preview (≤ 4,096 px images; 2,048 px PDF pages). */
  preview: string | null;
  thumb: string | null;
  /** Deep Zoom descriptor URL when the page is larger than the preview. */
  tiles: string | null;
  /** PDF text layer JSON. */
  text: string | null;
}

export interface Version {
  id: string;
  proofId: string;
  number: number;
  sha256: string;
  size: number;
  mime: string;
  originalName: string;
  note: string;
  uploadedBy: string;
  renderStatus: RenderStatus;
  renderError: { code: RenderErrorCode; detail: Record<string, unknown> } | null;
  /** Non-fatal render notes, e.g. only the first N pages were prepared. */
  renderWarnings: Array<{ code: RenderErrorCode; detail: Record<string, unknown> }>;
  viewer: ViewerKind;
  pageCount: number;
  width: number | null;
  height: number | null;
  colorMode: string | null;
  iccProfileName: string | null;
  dpi: number | null;
  bitDepth: number | null;
  pages: PageAssets[];
  /** URL of the original file (download; also pdf.js's source for vector rendering). */
  sourceUrl: string;
  createdAt: string;
}

export interface Proof {
  id: string;
  projectId: string;
  folderId: string | null;
  name: string;
  description: string;
  kind: ProofKind;
  status: ProofStatus;
  ownerId: string;
  dueAt: string | null;
  /** Approved and locked: no new comments, versions or decisions until a manager unlocks. */
  lockedAt: string | null;
  currentVersion: Version | null;
  versionCount: number;
  /** Open threads on the current version that the caller can see. */
  openThreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export type ThreadVisibility = 'everyone' | 'internal';
export type ThreadStatus = 'open' | 'resolved';

/** Who did something: an internal user or an external reviewer (guest, ADR 0010). */
export type PrincipalType = 'user' | 'guest';

export interface Comment {
  id: string;
  /** The conversation (root thread) this comment belongs to. */
  threadId: string;
  authorType: PrincipalType;
  authorId: string;
  body: string;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
}

/**
 * A thread is a conversation placed on a version. Carrying it forward adds a placement on the
 * new version (`carriedFromId`) that shares the root's comments and status.
 */
export interface Thread {
  id: string;
  rootId: string;
  proofId: string;
  versionId: string;
  number: number;
  page: number;
  /** Null for a general comment with no position. */
  at: { x: number; y: number } | null;
  shape: Shape | null;
  color: number;
  visibility: ThreadVisibility;
  status: ThreadStatus;
  resolvedBy: string | null;
  resolvedAt: string | null;
  carriedFromId: string | null;
  /** Carried and not yet touched since: drawn ghosted. */
  ghost: boolean;
  /** Carried onto a page that's missing or changed shape. */
  positionChanged: boolean;
  authorType: PrincipalType;
  authorId: string;
  createdAt: string;
  comments: Comment[];
}

/** One open thread the uploader can carry, resolve or leave behind on a new version. */
export interface CarryItem {
  thread: Thread;
  /** The placement on the new version, if it was carried. */
  carriedId: string | null;
  positionMayHaveChanged: boolean;
}

export interface UploadStatus {
  id: string;
  filename: string;
  length: number;
  offset: number;
  status: 'uploading' | 'done' | 'failed';
  proofId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  /** Version number on this proof with the same SHA-256, if any (warn, don't block). */
  duplicateOf: number | null;
  error: { code: string; message: string } | null;
}

// ----- Review loop (M2) -----

/**
 * Someone the caller may see on a proof. Guests never receive internal people's emails, and
 * only see internal people who take part in everyone-visible conversations or the review.
 */
export interface Person {
  type: PrincipalType;
  id: string;
  name: string;
  /** Only for internal callers, and for a guest's own entry. */
  email: string | null;
}

export interface Participant {
  person: Person;
  role: ParticipantRole;
  /** Guests see this participant (internal people can stay hidden from clients). */
  visibleToGuests: boolean;
  invitedAt: string;
  /** Latest decision on the current version in the active (or last) stage. */
  decision: Decision | null;
  decidedAt: string | null;
}

export interface ReviewStage {
  id: string;
  position: number;
  name: string;
  rule: Rule;
  quorumN: number | null;
  status: StageStatus;
  outcome: Outcome | null;
  startedAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
}

/** Everything the decision bar and review panel need, filtered for the caller. */
export interface ReviewState {
  proofId: string;
  status: ProofStatus;
  lockedAt: string | null;
  stage: ReviewStage | null;
  participants: Participant[];
  /** The caller's own position. */
  me: {
    participantRole: ParticipantRole | null;
    decision: Decision | null;
    /** Null when the caller can decide now. */
    blocker: DecideBlocker | null;
    canManage: boolean;
    /** Start or reply to everyone-visible threads. */
    canComment: boolean;
    /** Post internal-only threads (internal people). */
    canCommentInternal: boolean;
    /** Resolve, reopen, move pins, change visibility (internal people). */
    canTriage: boolean;
    canDownload: boolean;
    /** Create share links (view and comment; managers also download and decide). */
    canShare: boolean;
  };
  /** Open everyone-visible threads on the current version (what the decision guard counts). */
  openThreadCount: number;
}

/** One entry of the append-only decision record (PRD D-7). */
export interface DecisionRecord {
  id: string;
  proofId: string;
  versionId: string;
  versionNumber: number;
  versionSha256: string;
  stageName: string;
  principalType: PrincipalType;
  principalId: string;
  name: string;
  /** Internal callers only. */
  email: string | null;
  decision: Decision;
  note: string;
  openThreadsCount: number;
  /** Internal callers only. */
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  supersededBy: string | null;
}

export interface ShareLink {
  id: string;
  targetType: 'proof' | 'folder';
  targetId: string;
  projectId: string;
  label: string;
  canComment: boolean;
  canDownload: boolean;
  canDecide: boolean;
  hasPassword: boolean;
  requireVerifiedEmail: boolean;
  expiresAt: string | null;
  createdBy: string;
  revokedAt: string | null;
  createdAt: string;
  /** Full URL, for people who can manage the link. */
  url: string | null;
  /** Visits and comments through this link (access log summary). */
  visits: number;
}

/** A guest's view of themselves. */
export interface GuestMe {
  id: string;
  email: string | null;
  name: string;
  identified: boolean;
  verified: boolean;
  recentlyVerified: boolean;
  coached: boolean;
  /** Proofs this session can open. */
  proofIds: string[];
  /** Set when the session came through a share link. */
  shareLink: {
    id: string;
    canComment: boolean;
    canDownload: boolean;
    canDecide: boolean;
    requireVerifiedEmail: boolean;
  } | null;
}

/** The caller: an internal user, or a guest. */
export type Viewer = { type: 'user'; user: Me } | { type: 'guest'; guest: GuestMe };

export type NotificationKind =
  | 'review_requested'
  | 'mention'
  | 'reply'
  | 'new_version'
  | 'decision'
  | 'changes_required'
  | 'approved'
  | 'overdue'
  | 'access_requested';

export interface Notification {
  id: string;
  kind: NotificationKind;
  proofId: string | null;
  threadId: string | null;
  actor: { type: PrincipalType; id: string; name: string } | null;
  title: string;
  text: string;
  url: string;
  read: boolean;
  createdAt: string;
}

/** One row of My reviews (PRD Q-1). */
export interface MyReview {
  proof: Proof;
  projectName: string;
  stage: ReviewStage;
  role: ParticipantRole;
  overdue: boolean;
}
