// SPDX-License-Identifier: AGPL-3.0-only
// Org-level settings stored in the database, cached in memory.
// Adapted from Chat apps/server/src/modules/admin/settings.ts @ 6faa2f5.
import { DEFAULT_REMINDERS, type OrgSettings } from '@opensuite/proof-shared';
import type { DB } from '../../db/index.js';

export const DEFAULT_SETTINGS: OrgSettings = {
  name: '',
  allowSignupDomains: [],
  require2fa: false,
  ssoOnly: false,
  reviewFocus: 'mixed',
  defaultCanvas: 'neutral-gray',
  sampleProjectRequested: false,
  sampleProofId: null,
  sampleMadeAt: null,
  maxUploadMb: 5120,
  confirmOpenComments: true,
  privacyNoticeUrl: '',
  defaultTemplateId: null,
  reminders: DEFAULT_REMINDERS,
  archiveAfterDays: 0,
  purgeRenditionsAfterDays: 0,
  deleteArchivedAfterDays: 0,
  ipRetentionDays: 365,
};

/** Settings never sent to clients. */
type Stored = OrgSettings & { setupComplete: boolean };
const HIDDEN = { setupComplete: false };

export class SettingsStore {
  private cache: Stored = { ...DEFAULT_SETTINGS, ...HIDDEN };

  constructor(
    private db: DB,
    /** The env-configured upload cap; admins can lower it but never raise it above this. */
    private maxUploadCapMb: number,
  ) {}

  async load() {
    const rows = await this.db.selectFrom('org_settings').selectAll().execute();
    const next: Stored = { ...DEFAULT_SETTINGS, maxUploadMb: this.maxUploadCapMb, ...HIDDEN };
    for (const r of rows) {
      if (!(r.key in next)) continue;
      try {
        (next as unknown as Record<string, unknown>)[r.key] = JSON.parse(r.value);
      } catch {
        /* ignore corrupt values; the default stays */
      }
    }
    next.maxUploadMb = Math.min(next.maxUploadMb, this.maxUploadCapMb);
    this.cache = next;
  }

  get(): Stored {
    return this.cache;
  }

  /** Public, client-facing view. */
  public(): OrgSettings {
    const { setupComplete: _s, ...rest } = this.cache;
    return rest;
  }

  async update(patch: Partial<Stored>) {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const v = JSON.stringify(value);
      await this.db
        .insertInto('org_settings')
        .values({ key, value: v })
        .onConflict((oc) => oc.column('key').doUpdateSet({ value: v }))
        .execute();
    }
    await this.load();
  }
}
