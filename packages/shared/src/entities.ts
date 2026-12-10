// SPDX-License-Identifier: AGPL-3.0-only
// Wire-format entity types shared by server and clients.
import type { Shape } from './geometry.js';
import type { DecideBlocker, ParticipantRole } from './permissions.js';
import type {
  Decision,
  OnNewVersion,
  Outcome,
  ReminderPlan,
  Rule,
  StageStatus,
} from './workflow.js';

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
  /** How video times are shown: SMPTE timecode, frame numbers or seconds (PRD V-4). */
  timeDisplay: 'timecode' | 'frames' | 'seconds';
  /** The "first review" checklist on the projects page was closed (PRD B-3). */
  firstReviewDismissed: boolean;
}

/** Progress through the first-review checklist (PRD B-3), from what the person has done. */
export interface FirstReview {
  uploaded: boolean;
  invited: boolean;
  commented: boolean;
  decided: boolean;
  /** Where to try each step: the sample banner, or null without a sample project. */
  sampleProofId: string | null;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  theme: 'system',
  density: 'comfortable',
  emailNotifications: true,
  emailDelayMinutes: 30,
  quietHours: { enabled: false, start: '19:00', end: '08:00' },
  timeDisplay: 'timecode',
  firstReviewDismissed: false,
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
  /** The sample project's banner, where the first-review checklist starts (null until made). */
  sampleProofId: string | null;
  /** When the sample project was finished: the checklist counts only what people do after it. */
  sampleMadeAt: string | null;
  maxUploadMb: number;
  /** Ask "Approve anyway?" when open comments exist (PRD D-11). */
  confirmOpenComments: boolean;
  /** Link to the organization's privacy notice, shown to guests (empty: the built-in text). */
  privacyNoticeUrl: string;
  /** The org's default workflow template for new proofs (a project's own default wins). */
  defaultTemplateId: string | null;
  /** Default reminder schedule for review stages that don't set their own (PRD D-9). */
  reminders: ReminderPlan;
  /** Retention (PRD C-3); 0 turns each rule off. */
  archiveAfterDays: number;
  purgeRenditionsAfterDays: number;
  /** Delete archived projects for good after this many days (opt-in; legal hold exempts). */
  deleteArchivedAfterDays: number;
  /** IP addresses on decision records are truncated after this many days (PRD §7 Privacy). */
  ipRetentionDays: number;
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
  /** Who the project is for, e.g. a client or a department (PRD O-1). */
  client: string;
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
  /** Workflow template applied to new proofs (null: the org default). */
  defaultTemplateId: string | null;
  /** Exempt from retention purges (PRD C-4). */
  legalHold: boolean;
  lastActivityAt: string;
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
  | 'queued'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'needs_client'
  | 'needs_binary'
  /** Previews removed by retention (archived project); prepared again on unarchive. */
  | 'purged';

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
  | 'internal'
  | 'psd_no_composite'
  | 'codec_unsupported_in_browser'
  | 'needs_ffmpeg'
  | 'variable_frame_rate';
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
  'psd_no_composite',
  'codec_unsupported_in_browser',
  'needs_ffmpeg',
  'variable_frame_rate',
];

/** How the viewer shows a version. */
export type ViewerKind = 'image' | 'pdf' | 'video' | 'audio' | 'none';

/**
 * What we know about a video or audio file (PRD F-6, F-7). Read in the uploader's browser
 * (ADR 0008) or by an admin-supplied ffprobe. Frame rates are rational; never stored as floats.
 */
export interface MediaInfo {
  durationMs: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** Video only. */
  fpsNum: number | null;
  fpsDen: number | null;
  frameCount: number | null;
  /** The container flags drop-frame timecode (29.97 / 59.94 only). */
  dropFrame: boolean;
  /** Start timecode from the container's timecode track, e.g. 01:00:00;00. Display only. */
  startTimecode: string | null;
  /** Variable frame rate: frame numbers are approximate, comments anchor by time. */
  vfr: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  /** Display rotation from the container, in degrees clockwise. */
  rotation: 0 | 90 | 180 | 270;
  /** `client:<userId>` or `server`. */
  producedBy: string;
}

/** One sheet of scrub thumbnails: `count` tiles, left to right, top to bottom. */
export interface SpriteSheet {
  url: string;
  cols: number;
  rows: number;
  count: number;
  tileW: number;
  tileH: number;
  /** Index of the sheet's first thumbnail among all of the version's thumbnails. */
  first: number;
}

export interface MediaAssets {
  poster: string | null;
  sprites: SpriteSheet[];
  /** Milliseconds between consecutive scrub thumbnails. */
  spriteIntervalMs: number | null;
  /** Waveform peaks JSON (`Peaks`). */
  peaks: string | null;
  /** VP9/Opus WebM made by an admin-supplied ffmpeg, when there is one. */
  proxy: string | null;
}

/** Waveform peaks: per channel, interleaved min/max pairs scaled to −127…127. */
export interface Peaks {
  bucketsPerSecond: number;
  channels: number[][];
}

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
  /** Video and audio only. */
  media: MediaInfo | null;
  mediaAssets: MediaAssets | null;
  /**
   * Video and audio: the original streamed inline for playback (Range requests). Viewing, not
   * downloading: anyone who can see the proof can play it.
   */
  playUrl: string | null;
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
  labels: Label[];
  createdAt: string;
  updatedAt: string;
}

/** Org-defined proof labels (PRD O-4), colored from the annotation palette (1–7). */
export interface Label {
  id: string;
  name: string;
  color: number;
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
  /** Video: the frame or inclusive frame range the comment is about (PRD A-2). */
  frames: { start: number; end: number } | null;
  /** Audio (and variable-frame-rate video): the instant or range in milliseconds. */
  ms: { start: number; end: number } | null;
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
  /** The review stage this person decides in (0 = first). */
  stagePosition: number;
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
  deadlineHours: number | null;
  autoStart: boolean;
  lockOnApprove: boolean;
  /** Null: the org's default reminders. */
  reminders: ReminderPlan | null;
}

/** Everything the decision bar and review panel need, filtered for the caller. */
export interface ReviewState {
  proofId: string;
  status: ProofStatus;
  lockedAt: string | null;
  /** The active stage, else the last one that ran, else the first. */
  stage: ReviewStage | null;
  /** Every stage in order (PRD D-3). */
  stages: ReviewStage[];
  onNewVersion: OnNewVersion;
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
    /** Record a decision someone gave by phone or email (PRD D-10). */
    canDecideOnBehalf: boolean;
    canLock: boolean;
    canUnlock: boolean;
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
  /** Recorded by someone else on this reviewer's behalf (PRD D-10). */
  recordedBy: { id: string; name: string } | null;
  onBehalfReason: string | null;
  /** Brought in by an importer: historical, not made here (PRD §9). */
  imported: boolean;
}

// ----- Workflow templates (PRD D-4) -----

export interface TemplateReviewer {
  /** An internal person, or an email (guests are created when the template is applied). */
  userId?: string;
  email?: string;
  name?: string;
  role: ParticipantRole;
  allowDownload: boolean;
}

export interface TemplateStage {
  name: string;
  rule: Rule;
  quorumN: number | null;
  /** Hours from the stage's start to its due date (null: none, or the review's due date). */
  deadlineHours: number | null;
  autoStart: boolean;
  lockOnApprove: boolean;
  reminders: ReminderPlan | null;
  reviewers: TemplateReviewer[];
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  scope: 'org' | 'project';
  projectId: string | null;
  onNewVersion: OnNewVersion;
  /** Start the review as soon as a new proof's first version is ready. */
  startOnUpload: boolean;
  stages: TemplateStage[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** The caller may change or delete it. */
  canEdit: boolean;
}

// ----- Activity (PRD Q-6) -----

export type ActivityType =
  | 'proof.created'
  | 'version.uploaded'
  | 'thread.created'
  | 'thread.resolved'
  | 'thread.reopened'
  | 'review.started'
  | 'stage.started'
  | 'stage.completed'
  | 'stage.skipped'
  | 'decision.recorded'
  | 'proof.locked'
  | 'proof.unlocked'
  | 'participant.added'
  | 'participant.removed'
  | 'share.created'
  | 'share.revoked'
  | 'labels.changed'
  | 'certificate.created'
  | 'reminder.sent'
  | 'reminder.nudged';

export interface ActivityItem {
  id: string;
  proofId: string;
  type: ActivityType;
  actor: Person | null;
  /** Type-specific details (version number, stage name, decision, thread number…). */
  data: Record<string, string | number | boolean | null>;
  createdAt: string;
}

// ----- Search (PRD Q-3) -----

export interface SearchHit {
  kind: 'proof' | 'comment' | 'page';
  projectId: string;
  projectName: string;
  proofId: string;
  proofName: string;
  threadId: string | null;
  threadNumber: number | null;
  /** PDF page index (0-based, like thread pages) for text found in a document. */
  page: number | null;
  versionNumber: number | null;
  /** Plain text around the match; `marks` are [start, end) ranges of matched words. */
  snippet: string;
  marks: Array<[number, number]>;
}

// ----- Approval certificate (PRD D-8, Appendix A) -----

export interface CertificateRecord {
  id: string;
  createdAt: string;
  createdBy: string;
  orgName: string;
  proof: { id: string; name: string; projectName: string; status: ProofStatus };
  /** The version the certificate covers, or null for the whole proof. */
  versionId: string | null;
  versions: Array<{
    id: string;
    number: number;
    originalName: string;
    size: number;
    sha256: string;
    uploadedBy: string;
    createdAt: string;
  }>;
  stages: Array<{
    name: string;
    rule: Rule;
    quorumN: number | null;
    status: StageStatus;
    outcome: Outcome | null;
    startedAt: string | null;
    completedAt: string | null;
  }>;
  decisions: DecisionRecord[];
  /** SHA-256 of the record as it was when the certificate was made; `matches` compares now. */
  digest: string;
  matches: boolean;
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
  | 'due_soon'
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

// ----- Integrations (M5) -----

export interface ApiToken {
  id: string;
  name: string;
  scopes: import('./permissions.js').ApiScope[];
  userId: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  /** Present only in the response that created it. */
  token?: string;
}

export interface Bot {
  user: User;
  description: string;
  ownerId: string | null;
  tokens: ApiToken[];
}

export interface Webhook {
  id: string;
  name: string;
  url: string;
  events: import('./schemas.js').WebhookEvent[];
  projectId: string | null;
  active: boolean;
  /** Set when deliveries kept failing and the server turned it off. */
  disabledReason: string | null;
  createdBy: string;
  createdAt: string;
  /** Present only when created or after "Rotate secret". */
  secret?: string;
}

export interface WebhookDelivery {
  id: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
  nextAttemptAt: string | null;
}

export interface ChatIntegration {
  /** The URL to give Chat when registering the `/proof` command. */
  commandUrl: string;
  configured: boolean;
  linkedPeople: number;
}

// ----- Import (M5) -----

export type ImportStatus =
  'preparing' | 'ready' | 'running' | 'done' | 'failed' | 'undoing' | 'undone';

export interface ImportPreviewProject {
  sourceId: string;
  name: string;
  /** Archive: the folder path that becomes this project. */
  path?: string;
  folders: number;
  proofs: number;
  versions: number;
  threads: number;
  comments: number;
  decisions: number;
  bytes: number;
  selected: boolean;
  /** A few example proofs with their versions (archive grouping check). */
  sample: Array<{ name: string; folder: string; versions: string[] }>;
}

export interface ImportPreviewPerson {
  /** Email when the source has one, otherwise the vendor's id. */
  key: string;
  name: string;
  email: string | null;
  internal: boolean;
  /** 'guest', 'skip', or the id of a user here. */
  mapTo: string;
  matchedBy: 'email' | null;
}

export interface ImportPreview {
  projects: ImportPreviewProject[];
  people: ImportPreviewPerson[];
  /** Things that won't come across, with the reason. */
  unconvertible: Array<{ what: string; reason: string; count: number }>;
  bytes: number;
  /** Free space where files are stored, when the storage can tell (null for S3). */
  freeBytes: number | null;
  versionPatterns: string[];
}

export interface ImportReportItem {
  type: string;
  sourceId: string;
  name: string;
  reason?: string;
}

export interface ImportReport {
  created: Record<string, number>;
  matched: Array<{ email: string; userId: string }>;
  skipped: ImportReportItem[];
  approximate: ImportReportItem[];
  warnings: string[];
}

export interface ImportRun {
  id: string;
  source: import('./schemas.js').ImportSource;
  name: string;
  status: ImportStatus;
  error: string | null;
  progress: { done: number; total: number; current: string | null };
  preview: ImportPreview | null;
  report: ImportReport | null;
  createdBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  undoneAt: string | null;
}

// ----- Administration overview (M6, PRD C-1) -----

export interface AdminOverview {
  counts: {
    people: number;
    guests: number;
    projects: number;
    proofs: number;
    versions: number;
    activeReviews: number;
    overdueReviews: number;
  };
  storage: {
    kind: 'local' | 's3';
    /** Uploaded originals. */
    originalBytes: number;
    /** Previews, tiles and other files made from them. */
    renditionBytes: number;
    /** Local disk only: free and total space where the data lives. */
    freeBytes: number | null;
    totalBytes: number | null;
  };
  renders: {
    queued: number;
    running: number;
    /** Since this time yesterday. */
    done24h: number;
    failed24h: number;
    avgSeconds24h: number | null;
    oldestQueuedAt: string | null;
    recentFailures: Array<{
      proofId: string;
      proofName: string;
      versionNumber: number;
      format: string;
      error: string;
      at: string;
    }>;
  };
}

export interface AdminGuest {
  id: string;
  name: string;
  email: string;
  verified: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  /** Proofs they were asked to review. */
  proofCount: number;
}
