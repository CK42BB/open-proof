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

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  identities: IdentitiesTable;
  invites: InvitesTable;
  api_tokens: ApiTokensTable;
  audit_log: AuditLogTable;
  org_settings: OrgSettingsTable;
  kv: KvTable;
}
