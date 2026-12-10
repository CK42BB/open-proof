// SPDX-License-Identifier: AGPL-3.0-only
// Kysely table typings. Conventions (portable across SQLite and PostgreSQL, inherited from Chat):
//  - ids are ULID text; timestamps are ISO-8601 UTC text (sortable)
//  - booleans are integers 0/1; JSON is stored as text

type Bool = number;

// ----- Core (identity, settings, audit): migration 0001_core -----

export interface UsersTable {
  id: string;
  email: string;
  display_name: string;
  role: string;
  avatar_file_id: string | null;
  timezone: string;
  password_hash: string | null;
  totp_secret: string | null;
  totp_enabled: Bool;
  recovery_codes: string | null;
  preferences: string;
  bot_owner_id: string | null;
  /** 0006: what a bot account is for. */
  bot_description: string;
  deactivated_at: string | null;
  last_seen_at: string | null;
  created_at: string;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  token_hash: string;
  user_agent: string;
  ip: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
}

export interface IdentitiesTable {
  user_id: string;
  provider: string;
  subject: string;
  created_at: string;
}

export interface InvitesTable {
  id: string;
  code_hash: string;
  created_by: string;
  role: string;
  email: string | null;
  max_uses: number | null;
  uses: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ApiTokensTable {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  scopes: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface AuditLogTable {
  id: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  metadata: string;
  ip: string | null;
  created_at: string;
}

export interface OrgSettingsTable {
  key: string;
  value: string;
}

export interface KvTable {
  key: string;
  value: string;
  expires_at: string | null;
}

// ----- Proof core: migration 0002_proof_core -----

export interface ProjectsTable {
  id: string;
  name: string;
  description: string;
  status: string;
  due_at: string | null;
  created_by: string;
  created_at: string;
  archived_at: string | null;
  chat_webhook_url_enc: string | null;
  default_template_id: string | null;
  legal_hold: Bool;
  last_activity_at: string | null;
  /** 0007: who the project is for (PRD O-1); empty when not set. */
  client: string;
}

export interface ProjectMembersTable {
  project_id: string;
  user_id: string;
  role: string;
  created_at: string;
}

export interface FoldersTable {
  id: string;
  project_id: string;
  parent_id: string | null;
  name: string;
  position: number;
  created_at: string;
}

export interface ProofsTable {
  id: string;
  project_id: string;
  folder_id: string | null;
  name: string;
  description: string;
  kind: string;
  status: string;
  owner_id: string;
  current_version_id: string | null;
  due_at: string | null;
  on_new_version: string;
  locked_at: string | null;
  locked_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProofVersionsTable {
  id: string;
  proof_id: string;
  number: number;
  source_key: string;
  sha256: string;
  size: number;
  mime: string;
  /** Sniffed format (see modules/render/sniff.ts), e.g. 'png' or 'pdf'. */
  format: string;
  original_name: string;
  note: string;
  uploaded_by: string;
  render_status: string;
  render_error_code: string | null;
  render_error_detail: string | null;
  render_warnings: string;
  render_rev: string | null;
  page_count: number;
  width: number | null;
  height: number | null;
  color_mode: string | null;
  icc_profile_name: string | null;
  dpi: number | null;
  bit_depth: number | null;
  page_sizes_json: string;
  /** MediaInfo JSON for video and audio (0004_media). */
  media_json: string | null;
  text_indexed: Bool;
  created_at: string;
}

export interface RenditionsTable {
  id: string;
  version_id: string;
  kind: string;
  page: number;
  variant: string;
  storage_key: string;
  width: number | null;
  height: number | null;
  bytes: number;
  mime: string;
  produced_by: string;
  meta_json: string;
  created_at: string;
}

export interface RenderJobsTable {
  id: string;
  version_id: string;
  kind: string;
  status: string;
  attempts: number;
  run_after: string;
  locked_until: string | null;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  worker_id: string | null;
  created_at: string;
}

export interface UploadsTable {
  id: string;
  user_id: string;
  project_id: string;
  folder_id: string | null;
  proof_id: string | null;
  filename: string;
  note: string;
  length: number;
  offset: number;
  status: string;
  result_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface ThreadsTable {
  id: string;
  root_id: string;
  proof_id: string;
  version_id: string;
  number: number;
  page: number;
  frame_start: number | null;
  frame_end: number | null;
  time_start_ms: number | null;
  time_end_ms: number | null;
  shape_json: string | null;
  anchor_x: number | null;
  anchor_y: number | null;
  color: number;
  visibility: string;
  status: string;
  resolved_by: string | null;
  resolved_at: string | null;
  carried_from_id: string | null;
  ghost: Bool;
  position_changed: Bool;
  author_type: string;
  author_id: string;
  created_at: string;
  updated_at: string;
  /** 0006: an imported position that couldn't be converted exactly. */
  approximate: Bool;
}

export interface CommentsTable {
  id: string;
  thread_id: string;
  author_type: string;
  author_id: string;
  body: string;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
}

export interface CommentRevisionsTable {
  comment_id: string;
  body: string;
  edited_at: string;
}

// ----- Review loop: migration 0003_review_loop -----

export interface GuestsTable {
  id: string;
  email: string;
  name: string;
  email_verified_at: string | null;
  coached_at: string | null;
  erased_at: string | null;
  created_at: string;
}

export interface GuestSessionsTable {
  id: string;
  guest_id: string | null;
  share_link_id: string | null;
  token_hash: string;
  ip: string;
  user_agent: string;
  verified_at: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  hard_expires_at: string;
}

export interface SignInLinksTable {
  id: string;
  guest_id: string;
  proof_id: string;
  code_hash: string;
  delivery: string;
  expires_at: string;
  used_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface EmailCodesTable {
  id: string;
  session_id: string;
  email: string;
  name: string;
  code_hash: string;
  attempts: number;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface ShareLinksTable {
  id: string;
  project_id: string;
  target_type: string;
  target_id: string;
  token_hash: string;
  token_enc: string;
  label: string;
  can_comment: Bool;
  can_download: Bool;
  can_decide: Bool;
  password_hash: string | null;
  require_verified_email: Bool;
  expires_at: string | null;
  created_by: string;
  revoked_at: string | null;
  created_at: string;
}

export interface ShareLinkEventsTable {
  id: string;
  share_link_id: string;
  guest_id: string | null;
  action: string;
  proof_id: string | null;
  ip: string | null;
  created_at: string;
}

export interface ParticipantsTable {
  proof_id: string;
  principal_type: string;
  principal_id: string;
  role: string;
  stage_position: number;
  visible_to_guests: Bool;
  allow_download: Bool;
  invited_by: string | null;
  invited_at: string;
  last_viewed_version_id: string | null;
  last_viewed_at: string | null;
}

export interface ProofStagesTable {
  id: string;
  proof_id: string;
  position: number;
  name: string;
  rule: string;
  quorum_n: number | null;
  status: string;
  outcome: string | null;
  started_at: string | null;
  due_at: string | null;
  completed_at: string | null;
  deadline_hours: number | null;
  auto_start: Bool;
  lock_on_approve: Bool;
  reminders_json: string | null;
  reminders_sent_json: string;
}

export interface DecisionsTable {
  id: string;
  proof_id: string;
  version_id: string;
  version_number: number;
  version_sha256: string;
  stage_id: string;
  stage_name: string;
  principal_type: string;
  principal_id: string;
  principal_email_snapshot: string;
  principal_name_snapshot: string;
  decision: string;
  note: string;
  open_threads_count: number;
  recorded_by_user_id: string | null;
  on_behalf_reason: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
  superseded_by: string | null;
  imported: Bool;
}

export interface NotificationsTable {
  id: string;
  recipient_type: string;
  recipient_id: string;
  kind: string;
  proof_id: string | null;
  thread_id: string | null;
  actor_type: string | null;
  actor_id: string | null;
  title: string;
  text: string;
  url: string;
  urgent: Bool;
  read_at: string | null;
  emailed_at: string | null;
  created_at: string;
}

export interface PushSubscriptionsTable {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
}

export interface ProofFollowsTable {
  proof_id: string;
  user_id: string;
  following: Bool;
  created_at: string;
}

export interface CommentMentionsTable {
  comment_id: string;
  principal_type: string;
  principal_id: string;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  identities: IdentitiesTable;
  invites: InvitesTable;
  api_tokens: ApiTokensTable;
  audit_log: AuditLogTable;
  org_settings: OrgSettingsTable;
  kv: KvTable;
  projects: ProjectsTable;
  project_members: ProjectMembersTable;
  folders: FoldersTable;
  proofs: ProofsTable;
  proof_versions: ProofVersionsTable;
  renditions: RenditionsTable;
  render_jobs: RenderJobsTable;
  uploads: UploadsTable;
  threads: ThreadsTable;
  comments: CommentsTable;
  comment_revisions: CommentRevisionsTable;
  guests: GuestsTable;
  guest_sessions: GuestSessionsTable;
  sign_in_links: SignInLinksTable;
  email_codes: EmailCodesTable;
  share_links: ShareLinksTable;
  share_link_events: ShareLinkEventsTable;
  participants: ParticipantsTable;
  proof_stages: ProofStagesTable;
  decisions: DecisionsTable;
  notifications: NotificationsTable;
  push_subscriptions: PushSubscriptionsTable;
  proof_follows: ProofFollowsTable;
  comment_mentions: CommentMentionsTable;
  workflow_templates: WorkflowTemplatesTable;
  labels: LabelsTable;
  proof_labels: ProofLabelsTable;
  activity: ActivityTable;
  certificates: CertificatesTable;
  search_docs: SearchDocsTable;
  webhooks: WebhooksTable;
  webhook_deliveries: WebhookDeliveriesTable;
  chat_links: ChatLinksTable;
  imports: ImportsTable;
  import_map: ImportMapTable;
}

// ----- Workflow and compliance: migration 0005_workflow_compliance -----

export interface WorkflowTemplatesTable {
  id: string;
  name: string;
  description: string;
  project_id: string | null;
  on_new_version: string;
  start_on_upload: Bool;
  stages_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface LabelsTable {
  id: string;
  name: string;
  color: number;
  created_at: string;
}

export interface ProofLabelsTable {
  proof_id: string;
  label_id: string;
}

export interface ActivityTable {
  id: string;
  project_id: string;
  proof_id: string;
  actor_type: string | null;
  actor_id: string | null;
  type: string;
  data_json: string;
  created_at: string;
}

export interface CertificatesTable {
  id: string;
  proof_id: string;
  version_id: string | null;
  created_by: string;
  created_at: string;
  digest: string;
}

export interface SearchDocsTable {
  id: string;
  kind: string;
  project_id: string;
  proof_id: string;
  thread_id: string | null;
  version_id: string | null;
  page: number | null;
  visibility: string;
  title: string;
  body: string;
  updated_at: string;
}

// ----- Integrations and import: migration 0006_integrations_import -----

export interface WebhooksTable {
  id: string;
  name: string;
  url: string;
  secret_enc: string;
  events_json: string;
  project_id: string | null;
  active: Bool;
  consecutive_failures: number;
  disabled_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface WebhookDeliveriesTable {
  id: string;
  webhook_id: string;
  event: string;
  payload_json: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  locked_until: string | null;
  last_status: number | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

export interface ChatLinksTable {
  chat_user_id: string;
  user_id: string;
  chat_user_name: string;
  created_at: string;
}

export interface ImportsTable {
  id: string;
  source: string;
  status: string;
  name: string;
  options_json: string;
  preview_json: string | null;
  report_json: string | null;
  checkpoint_json: string;
  credentials_enc: string | null;
  credentials_expire_at: string | null;
  staging_key: string | null;
  error: string | null;
  progress_json: string;
  locked_until: string | null;
  created_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  undone_at: string | null;
}

export interface ImportMapTable {
  import_id: string;
  seq: number;
  entity_type: string;
  entity_id: string;
  source_id: string;
  created_at: string;
}
