// SPDX-License-Identifier: AGPL-3.0-only
// Request-body schemas. The server validates with these; clients may use them for forms.
import { z } from 'zod';
import { API_SCOPES } from './permissions.js';
import { Shape } from './geometry.js';

export const password = z.string().min(10, 'Passwords must be at least 10 characters').max(256);
export const email = z.string().trim().toLowerCase().email().max(254);
export const displayName = z.string().trim().min(1).max(80);
export const id = z.string().min(1).max(64);
export const role = z.enum(['owner', 'admin', 'member', 'bot']);
export const reviewFocus = z.enum(['images', 'documents', 'video', 'mixed']);
export const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Enter a domain such as example.com');

export const SetupInput = z.object({
  orgName: z.string().trim().min(1).max(80),
  email,
  displayName,
  password,
  reviewFocus: reviewFocus.default('mixed'),
  sampleProject: z.boolean().default(true),
});

export const LoginInput = z.object({
  email: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(256),
  totp: z.string().trim().max(32).optional(),
});

export const RegisterInput = z.object({
  inviteCode: z.string().min(1).max(128),
  email,
  displayName,
  password,
});

export const ChangePasswordInput = z.object({
  currentPassword: z.string().max(256).optional(),
  newPassword: password,
});

export const TotpEnableInput = z.object({
  secret: z.string().min(16).max(64),
  code: z.string().max(12),
});
export const TotpDisableInput = z.object({ code: z.string().max(32) });

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time such as 18:30');

export const UpdateProfileInput = z
  .object({
    displayName,
    timezone: z.string().trim().max(64),
    preferences: z
      .object({
        theme: z.enum(['system', 'light', 'dark']),
        density: z.enum(['comfortable', 'compact']),
        emailNotifications: z.boolean(),
        emailDelayMinutes: z.number().int().min(0).max(1440),
        quietHours: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm }),
        timeDisplay: z.enum(['timecode', 'frames', 'seconds']),
        firstReviewDismissed: z.boolean(),
      })
      .partial(),
  })
  .partial();

export const CreateInviteInput = z.object({
  role: z.enum(['admin', 'member']).default('member'),
  email: email.optional(),
  maxUses: z.number().int().min(1).max(1000).optional(),
  expiresInDays: z.number().int().min(1).max(90).default(7),
});

export const UpdateUserInput = z
  .object({
    role: z.enum(['owner', 'admin', 'member']),
    deactivated: z.boolean(),
  })
  .partial();

export const UpdateOrgSettingsInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    allowSignupDomains: z.array(domain).max(50),
    require2fa: z.boolean(),
    ssoOnly: z.boolean(),
    reviewFocus,
    defaultCanvas: z.enum(['neutral-gray', 'dark-gray', 'black', 'white', 'checker']),
    maxUploadMb: z.number().int().min(1).max(1_048_576),
    confirmOpenComments: z.boolean(),
    privacyNoticeUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2000)]),
    defaultTemplateId: z.string().min(1).max(64).nullable(),
    reminders: z.lazy(() => reminderPlan),
    archiveAfterDays: z.number().int().min(0).max(36_500),
    purgeRenditionsAfterDays: z.number().int().min(0).max(36_500),
    deleteArchivedAfterDays: z.number().int().min(0).max(36_500),
    ipRetentionDays: z.number().int().min(1).max(36_500),
  })
  .partial();

// ----- Proof domain (M1) -----

const name = z.string().trim().min(1, 'Enter a name').max(120);
const description = z.string().trim().max(4000);
const isoDate = z.iso.datetime({ offset: true });
export const projectRole = z.enum(['manager', 'contributor', 'viewer']);

const client = z.string().trim().max(120);

export const CreateProjectInput = z.object({
  name,
  description: description.default(''),
  client: client.default(''),
  dueAt: isoDate.nullable().optional(),
});
export const UpdateProjectInput = z
  .object({
    name,
    description,
    client,
    dueAt: isoDate.nullable(),
    archived: z.boolean(),
    /** OpenChat incoming-webhook URL (org admins only; stored encrypted). Empty clears it. */
    chatWebhookUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2000)]),
    defaultTemplateId: id.nullable(),
    legalHold: z.boolean(),
  })
  .partial();

export const AddProjectMemberInput = z.object({ userId: id, role: projectRole });
export const UpdateProjectMemberInput = z.object({ role: projectRole });

export const CreateFolderInput = z.object({ name, parentId: id.nullable().optional() });
export const UpdateFolderInput = z
  .object({ name, parentId: id.nullable(), position: z.number().int().min(0).max(100_000) })
  .partial();

export const UpdateProofInput = z
  .object({ name, description, folderId: id.nullable(), dueAt: isoDate.nullable(), ownerId: id })
  .partial();

/** Metadata a client sends when it starts a resumable upload (tus `Upload-Metadata`). */
export const UploadMetadata = z
  .object({
    filename: z.string().trim().min(1).max(255),
    projectId: id.optional(),
    folderId: id.optional(),
    proofId: id.optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .refine((m) => !!m.projectId !== !!m.proofId, {
    message: 'Send either projectId (new proof) or proofId (new version)',
  });

export const commentBody = z.string().trim().min(1, 'Write a comment').max(10_000);
export const annotationColor = z.number().int().min(1).max(8);

/** People mentioned in a comment (chosen from the proof's people list). */
export const Mentions = z
  .array(z.object({ type: z.enum(['user', 'guest']), id }))
  .max(20)
  .default([]);

/** An inclusive time range; start = end is an instant. */
export const TimeRange = (max: number) =>
  z
    .object({ start: z.number().int().min(0).max(max), end: z.number().int().min(0).max(max) })
    .refine((r) => r.end >= r.start, { message: 'The range ends before it starts.' });

export const CreateThreadInput = z.object({
  page: z.number().int().min(0).max(100_000).default(0),
  /** Omit for a general comment that isn't placed on the artwork. */
  at: z
    .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
    .nullable()
    .default(null),
  shape: Shape.nullable().default(null),
  /** Video: a frame (start = end) or an inclusive range. */
  frames: TimeRange(10_000_000).nullable().default(null),
  /** Audio: an instant (start = end) or a range, in milliseconds. */
  ms: TimeRange(86_400_000).nullable().default(null),
  color: annotationColor.default(1),
  visibility: z.enum(['everyone', 'internal']).default('everyone'),
  body: commentBody,
  mentions: Mentions,
});

export const UpdateThreadInput = z
  .object({
    status: z.enum(['open', 'resolved']),
    visibility: z.enum(['everyone', 'internal']),
    at: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
    shape: Shape.nullable(),
    color: annotationColor,
  })
  .partial();

export const CreateCommentInput = z.object({ body: commentBody, mentions: Mentions });
export const UpdateCommentInput = z.object({ body: commentBody });

export const CarryForwardInput = z.object({
  items: z
    .array(z.object({ threadId: id, action: z.enum(['carry', 'resolve', 'leave']) }))
    .max(5000),
});

// ----- Review loop (M2) -----

export const participantRole = z.enum(['reviewer', 'decision_maker', 'viewer']);
export const decision = z.enum([
  'approved',
  'approved_with_changes',
  'changes_required',
  'not_relevant',
]);
export const rule = z.enum(['all', 'any', 'decision_maker', 'quorum']);

/** A reviewer: an existing user, or an email (unknown emails become guests). */
export const ReviewerInput = z
  .object({
    userId: id.optional(),
    email: email.optional(),
    name: displayName.optional(),
    role: participantRole.default('reviewer'),
    /** Guests may download the original (off by default, PRD S-6). */
    allowDownload: z.boolean().default(false),
  })
  .refine((r) => !!r.userId !== !!r.email, { message: 'Give either a person or an email' });

export const SendForReviewInput = z.object({
  reviewers: z.array(ReviewerInput).max(100).default([]),
  /** Multi-stage reviews: the stages (and their reviewers) replace `reviewers` and `rule`. */
  stages: z.lazy(() => z.array(StageInput).min(1).max(10)).optional(),
  onNewVersion: z.lazy(() => onNewVersion).optional(),
  rule: rule.default('all'),
  quorumN: z.number().int().min(1).max(100).nullable().default(null),
  dueAt: isoDate.nullable().default(null),
  /** Shown in the invitation ("What changed", what to look at). */
  message: z.string().trim().max(2000).default(''),
});

export const AddParticipantsInput = z.object({
  reviewers: z.array(ReviewerInput).min(1).max(100),
  message: z.string().trim().max(2000).default(''),
});

export const UpdateParticipantInput = z
  .object({ role: participantRole, visibleToGuests: z.boolean(), allowDownload: z.boolean() })
  .partial();

export const UpdateReviewInput = z
  .object({ rule, quorumN: z.number().int().min(1).max(100).nullable(), dueAt: isoDate.nullable() })
  .partial();

export const DecideInput = z.object({
  versionId: id,
  decision,
  note: z.string().trim().max(4000).default(''),
  /** The open-comment count the person saw and accepted (PRD D-11). */
  confirmOpenComments: z.number().int().min(0).optional(),
});

export const UnlockInput = z.object({ reason: z.string().trim().min(1, 'Say why').max(500) });
export const LockInput = z.object({ reason: z.string().trim().max(500).default('') });

/** A decision received by phone or email, recorded by a producer (PRD D-10). */
export const OnBehalfInput = z.object({
  principalType: z.enum(['user', 'guest']),
  principalId: id,
  versionId: id,
  decision,
  note: z.string().trim().max(4000).default(''),
  reason: z.string().trim().min(1, 'Say how they told you').max(500),
  confirmOpenComments: z.number().int().min(0).optional(),
});

// ----- Multi-stage workflows and templates (M4, PRD D-3, D-4, D-9) -----

const hours = z
  .number()
  .int()
  .min(1)
  .max(24 * 365);
export const onNewVersion = z.enum(['restart_stage', 'restart_all', 'continue']);
export const reminderPlan = z.object({
  beforeHours: z.array(hours).max(5),
  atDue: z.boolean(),
  everyHoursAfter: z
    .number()
    .int()
    .min(0)
    .max(24 * 30),
  escalateAfterHours: z
    .number()
    .int()
    .min(0)
    .max(24 * 90),
});

export const StageInput = z.object({
  /** An existing stage of this proof (keeps its history); omit for a new one. */
  id: id.optional(),
  name: z.string().trim().min(1, 'Name the stage').max(80),
  rule: rule.default('all'),
  quorumN: z.number().int().min(1).max(100).nullable().default(null),
  deadlineHours: hours.nullable().default(null),
  autoStart: z.boolean().default(true),
  lockOnApprove: z.boolean().default(false),
  reminders: reminderPlan.nullable().default(null),
  reviewers: z.array(ReviewerInput).max(100).default([]),
});

/** Set a proof's stages. Finished stages can't change; their reviewers stay. */
export const SetWorkflowInput = z.object({
  onNewVersion: onNewVersion.default('restart_stage'),
  stages: z.array(StageInput).min(1, 'Add a stage').max(10),
});

export const TemplateInput = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(80),
  description: z.string().trim().max(500).default(''),
  /** Null: an org template (admins). Otherwise a project template (its managers). */
  projectId: id.nullable().default(null),
  onNewVersion: onNewVersion.default('restart_stage'),
  startOnUpload: z.boolean().default(false),
  stages: z
    .array(StageInput.omit({ id: true }))
    .min(1, 'Add a stage')
    .max(10),
});
export const UpdateTemplateInput = TemplateInput.omit({ projectId: true }).partial();

export const ApplyTemplateInput = z.object({ templateId: id });

export const StartStageInput = z.object({
  dueAt: isoDate.nullable().default(null),
  message: z.string().trim().max(2000).default(''),
});

// ----- Labels, activity, search, certificates (M4) -----

export const LabelInput = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(40),
  color: annotationColor.refine((c) => c <= 7, 'Pick a color'),
});
export const UpdateLabelInput = LabelInput.partial();
export const SetProofLabelsInput = z.object({ labelIds: z.array(id).max(20) });

export const ActivityQuery = z.object({
  before: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  projectId: id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const CertificateQuery = z.object({ versionId: id.optional() });

export const CreateShareLinkInput = z.object({
  targetType: z.enum(['proof', 'folder']),
  targetId: id,
  label: z.string().trim().max(120).default(''),
  canComment: z.boolean().default(true),
  canDownload: z.boolean().default(false),
  canDecide: z.boolean().default(false),
  password: z.string().min(6, 'Use at least 6 characters').max(256).optional(),
  requireVerifiedEmail: z.boolean().default(false),
  expiresAt: isoDate.nullable().default(null),
});

export const UpdateShareLinkInput = z
  .object({
    label: z.string().trim().max(120),
    expiresAt: isoDate.nullable(),
    revoked: z.literal(true),
  })
  .partial();

// Guest flows. Codes arrive in the URL fragment, never in a query string (kept out of logs).
export const RedeemInput = z.object({ code: z.string().min(16).max(128) });
export const OpenShareLinkInput = z.object({
  token: z.string().min(16).max(128),
  password: z.string().max(256).optional(),
});
export const IdentifyInput = z.object({ name: displayName, email });
export const VerifyCodeInput = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
});
export const UpdateGuestMeInput = z
  .object({ name: displayName, coached: z.literal(true) })
  .partial();
export const RequestAccessInput = z.object({
  proofId: id,
  email,
  name: displayName,
  note: z.string().trim().max(1000).default(''),
});

export const PushSubscriptionInput = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});

export const ReadNotificationsInput = z.object({ ids: z.array(id).max(500).optional() });
export const FollowInput = z.object({ following: z.boolean() });

// ----- Integrations (M5): API tokens, bot accounts, webhooks (PRD I-3, I-4) -----

export const apiScope = z.enum(API_SCOPES);
export const CreateTokenInput = z.object({
  name: z.string().trim().min(1, 'Name the token').max(80),
  scopes: z.array(apiScope).min(1, 'Choose at least one scope').max(API_SCOPES.length),
  /** Null: never expires. */
  expiresInDays: z.number().int().min(1).max(3650).nullable().default(90),
});
export const CreateBotInput = z.object({
  name: displayName,
  description: z.string().trim().max(300).default(''),
});
export const UpdateBotInput = z
  .object({ name: displayName, description: z.string().trim().max(300), active: z.boolean() })
  .partial();

export const WEBHOOK_EVENTS = [
  'proof.created',
  'version.created',
  'render.ready',
  'render.failed',
  'comment.created',
  'thread.resolved',
  'decision.created',
  'stage.completed',
  'proof.approved',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const webhookEvent = z.enum(WEBHOOK_EVENTS);
export const CreateWebhookInput = z.object({
  name: z.string().trim().min(1, 'Name the webhook').max(80),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  events: z.array(webhookEvent).min(1, 'Choose at least one event').max(WEBHOOK_EVENTS.length),
  /** Null: every project. */
  projectId: id.nullable().default(null),
});
export const UpdateWebhookInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    url: z.url({ protocol: /^https?$/ }).max(2000),
    events: z.array(webhookEvent).min(1).max(WEBHOOK_EVENTS.length),
    projectId: id.nullable(),
    active: z.boolean(),
  })
  .partial();

// ----- Chat slash command (PRD I-6) -----

export const ChatSettingsInput = z.object({
  /** The signing secret Chat showed when the admin registered `/proof`. Empty turns it off. */
  slashSecret: z.string().trim().max(200),
});
/** Chat's custom slash command payload (OpenChat docs/api: "Slash command payload"). */
export const ChatCommandPayload = z.object({
  command: z.string().max(64),
  text: z.string().max(4000).default(''),
  user_id: z.string().min(1).max(64),
  user_name: z.string().max(120).default(''),
  channel_id: z.string().max(64).optional(),
  channel_name: z.string().max(120).optional(),
  thread_root_id: z.string().max(64).nullable().optional(),
});
export type ChatCommandPayload = z.output<typeof ChatCommandPayload>;
export const LinkChatInput = z.object({ code: z.string().min(16).max(400) });

// ----- Import (PRD §6.13, §9) -----

/**
 * `archive`, or a service id the server's import module knows (GET /imports/sources). The
 * services are listed there, not here, so third-party names stay in the import module (brand
 * corpus §6, nominative allowlist).
 */
export type ImportSource = string;
export const importSource = z.string().regex(/^[a-z0-9]{2,20}$/, 'Unknown source');

/** Version grouping patterns for archive import; each needs a name group and a number group. */
export const DEFAULT_VERSION_PATTERNS = [
  '^(?<name>.+?)[ _-]?v(?<n>\\d+)$',
  '^(?<name>.+?)[ _-]r(?<n>\\d+)$',
  '^(?<name>.+?)_(?<n>\\d{3})$',
] as const;

export const StartVendorImportInput = z.object({
  source: importSource,
  name: z.string().trim().min(1).max(120).optional(),
  /** The service's API key, or an access token from the customer's own OAuth credential. */
  credential: z.string().trim().min(8, 'Paste the key').max(4000),
  /** OAuth services: refresh token and client id/secret, so long imports can renew access. */
  refreshToken: z.string().trim().max(4000).optional(),
  clientId: z.string().trim().max(200).optional(),
  clientSecret: z.string().trim().max(400).optional(),
});
export const UpdateImportInput = z
  .object({
    /** Archive: replace the grouping patterns and re-run the preview. */
    versionPatterns: z.array(z.string().min(3).max(200)).min(1).max(10),
    /** Source project ids to bring in (default: all). */
    projects: z.array(z.string().max(200)).max(5000),
    /** Source person key (email or vendor id) → 'guest' | 'skip' | a user id here. */
    people: z.record(z.string().max(320), z.string().max(64)),
    /** Archive: put everything into this existing project instead of one per top folder. */
    intoProjectId: id.nullable(),
  })
  .partial();
