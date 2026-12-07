// SPDX-License-Identifier: AGPL-3.0-only
// Retention (PRD C-3, C-4, §7 Privacy), all off by default except IP truncation:
//  - archive projects with no activity for N days (reversible);
//  - remove the previews of projects archived for N days (a cache: originals stay, and
//    unarchiving prepares them again);
//  - delete projects archived for N days, for good (opt-in);
//  - keep only the network part of IP addresses on decision records after N days (default 365).
// Projects under legal hold are never purged or deleted. Every action is audit-logged.
import type { Ctx } from '../context.js';
import { nowIso } from '../lib/time.js';
import { audit } from '../modules/admin/audit.js';
import { deleteProject } from '../modules/projects/routes.js';
import { publishProject } from '../modules/projects/service.js';
import { renditionPrefix } from '../modules/proofs/service.js';
import { truncateIps } from '../modules/workflow/service.js';

const DAY = 24 * 3_600_000;
const before = (days: number) => new Date(Date.now() - days * DAY).toISOString();

export interface RetentionReport {
  archived: number;
  purgedVersions: number;
  deleted: number;
  ipsTruncated: number;
  abandonedPreviews: number;
}

export async function runRetention(ctx: Ctx): Promise<RetentionReport> {
  const s = ctx.settings.get();
  const report: RetentionReport = {
    archived: 0,
    purgedVersions: 0,
    deleted: 0,
    ipsTruncated: 0,
    abandonedPreviews: 0,
  };

  if (s.archiveAfterDays > 0) {
    const stale = await ctx.db
      .selectFrom('projects')
      .select(['id', 'name'])
      .where('status', '=', 'active')
      .where('last_activity_at', '<', before(s.archiveAfterDays))
      .limit(500)
      .execute();
    for (const p of stale) {
      await ctx.db
        .updateTable('projects')
        .set({ status: 'archived', archived_at: nowIso() })
        .where('id', '=', p.id)
        .where('status', '=', 'active')
        .execute();
      await audit(ctx, {
        actorId: null,
        action: 'project.auto_archive',
        targetType: 'project',
        targetId: p.id,
        metadata: { name: p.name, afterDays: s.archiveAfterDays },
        ip: null,
      });
      await publishProject(ctx, p.id, 'project.updated');
      report.archived++;
    }
  }

  if (s.purgeRenditionsAfterDays > 0) {
    const projects = await ctx.db
      .selectFrom('projects')
      .select(['id', 'name'])
      .where('status', '=', 'archived')
      .where('legal_hold', '=', 0)
      .where('archived_at', '<', before(s.purgeRenditionsAfterDays))
      .limit(100)
      .execute();
    for (const p of projects) {
      const versions = await ctx.db
        .selectFrom('proof_versions')
        .innerJoin('proofs', 'proofs.id', 'proof_versions.proof_id')
        .select(['proof_versions.id', 'proof_versions.proof_id', 'proof_versions.number'])
        .where('proofs.project_id', '=', p.id)
        .where('proof_versions.render_status', 'in', ['ready', 'failed', 'needs_client'])
        .execute();
      if (!versions.length) continue;
      for (const v of versions) {
        await ctx.storage
          .deletePrefix(renditionPrefix(v.proof_id, v.number, '').replace(/\/+$/, '/'))
          .catch((err) => ctx.log.warn({ err, versionId: v.id }, 'could not remove previews'));
        await ctx.db.deleteFrom('renditions').where('version_id', '=', v.id).execute();
        await ctx.db
          .updateTable('proof_versions')
          .set({ render_status: 'purged', render_rev: null })
          .where('id', '=', v.id)
          .execute();
        report.purgedVersions++;
      }
      await audit(ctx, {
        actorId: null,
        action: 'project.purge_previews',
        targetType: 'project',
        targetId: p.id,
        metadata: { name: p.name, versions: versions.length },
        ip: null,
      });
    }
  }

  if (s.deleteArchivedAfterDays > 0) {
    const projects = await ctx.db
      .selectFrom('projects')
      .select(['id', 'name'])
      .where('status', '=', 'archived')
      .where('legal_hold', '=', 0)
      .where('archived_at', '<', before(s.deleteArchivedAfterDays))
      .limit(20)
      .execute();
    for (const p of projects) {
      await deleteProject(ctx, p, {
        actorId: null,
        ip: null,
        action: 'project.retention_delete',
      });
      report.deleted++;
    }
  }

  if (s.ipRetentionDays > 0)
    report.ipsTruncated = await truncateIps(ctx, before(s.ipRetentionDays));
  report.abandonedPreviews = await cleanupAbandonedDerivatives(ctx);
  return report;
}

/**
 * Browser-made video and audio previews (ADR 0008) are uploaded under an attempt id; only the
 * attempt that finished is used. Remove the others once the version is ready (recent versions
 * only: abandoned attempts happen around upload time, and listing storage isn't free).
 */
export async function cleanupAbandonedDerivatives(ctx: Ctx) {
  const versions = await ctx.db
    .selectFrom('proof_versions')
    .select(['id', 'proof_id', 'number', 'render_rev'])
    .where('render_status', '=', 'ready')
    .where('render_rev', 'is not', null)
    .where('created_at', '>', before(7))
    .where('media_json', 'is not', null)
    .limit(500)
    .execute();
  let removed = 0;
  for (const v of versions) {
    const root = renditionPrefix(v.proof_id, v.number, '').replace(/\/+$/, '/');
    const revs = new Set<string>();
    for await (const key of ctx.storage.list(root)) {
      const rev = key.slice(root.length).split('/')[0];
      if (rev && rev !== v.render_rev) revs.add(rev);
    }
    for (const rev of revs) {
      await ctx.storage.deletePrefix(`${root}${rev}/`).catch(() => {});
      removed++;
    }
  }
  return removed;
}
