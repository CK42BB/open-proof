// SPDX-License-Identifier: AGPL-3.0-only
// Import runs (PRD §6.13): create → preparing (the source is read in the background) → ready
// (preview; options can change) → running → done | failed → undone. A run that stopped while
// running (restart) is resumed by the scheduler once its lease runs out. Vendor credentials are
// kept encrypted only while needed: removed when the run finishes, or after 7 days.
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_VERSION_PATTERNS,
  type ImportPreview,
  type ImportReport,
  type ImportRun,
  type ImportSource,
  type ImportStatus,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { ImportsTable } from '../../db/schema.js';
import { decryptAtRest, encryptAtRest } from '../../lib/crypto.js';
import { ulid } from '../../lib/ids.js';
import { DAY, isoIn, nowIso } from '../../lib/time.js';
import { DEFAULT_ZIP_LIMITS } from '../../lib/zip.js';
import { folderSource, zipSource } from './archive.js';
import {
  buildPreview,
  loadModel,
  removeImportFiles,
  runImport,
  storeModel,
  undoImport,
  type ImportOptions,
} from './engine.js';
import { frameioSource, type FrameioCredential } from './frameio.js';
import type { ClientDeps } from './http.js';
import type { Source } from './model.js';
import { ziflowSource } from './ziflow.js';

/** Tests replace the network with recorded responses here. */
export const importDeps: ClientDeps = {};

const CREDENTIAL_DAYS = 7;
const LEASE_MS = 2 * 60_000;

export const stagingFile = (ctx: Ctx, id: string) =>
  path.join(ctx.config.dataDir, 'import-staging', `${id}.zip`);

export function toRun(r: ImportsTable): ImportRun {
  return {
    id: r.id,
    source: r.source as ImportSource,
    name: r.name,
    status: r.status as ImportStatus,
    error: r.error,
    progress: json(r.progress_json, { done: 0, total: 0, current: null }),
    preview: r.preview_json ? json<ImportPreview | null>(r.preview_json, null) : null,
    report: r.report_json ? json<ImportReport | null>(r.report_json, null) : null,
    createdBy: r.created_by,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    undoneAt: r.undone_at,
  };
}

export async function importRow(ctx: Ctx, id: string) {
  return ctx.db.selectFrom('imports').selectAll().where('id', '=', id).executeTakeFirst();
}

export function sourceFor(ctx: Ctx, r: ImportsTable): Source {
  const opts = json<ImportOptions>(r.options_json, {});
  // A folder on the server: only the admin CLI sets this option (never the web API).
  if (r.source === 'archive' && opts.folderPath)
    return folderSource(opts.folderPath, opts.versionPatterns ?? DEFAULT_VERSION_PATTERNS);
  if (r.source === 'archive')
    return zipSource(
      stagingFile(ctx, r.id),
      r.name,
      opts.versionPatterns ?? DEFAULT_VERSION_PATTERNS,
      {
        ...DEFAULT_ZIP_LIMITS,
        maxEntryBytes: ctx.settings.get().maxUploadMb * 1024 * 1024,
      },
    );
  const plain = r.credentials_enc ? decryptAtRest(ctx.config.secret, r.credentials_enc) : null;
  if (!plain)
    throw new Error(
      'The credential for this import was removed (it’s kept for 7 days). Start a new import.',
    );
  if (r.source === 'ziflow') return ziflowSource(plain, importDeps);
  if (r.source === 'frameio')
    return frameioSource(
      json<FrameioCredential>(plain, { accessToken: '' }),
      importDeps,
      async (c) => {
        // Keep a renewed token for the rest of the run (and a resume).
        await ctx.db
          .updateTable('imports')
          .set({ credentials_enc: encryptAtRest(ctx.config.secret, JSON.stringify(c)) })
          .where('id', '=', r.id)
          .execute();
      },
    );
  throw new Error(`Unknown import source ${r.source}`);
}

export async function createImport(
  ctx: Ctx,
  i: { source: ImportSource; name: string; createdBy: string; credential?: string },
) {
  const now = nowIso();
  const row: ImportsTable = {
    id: ulid(),
    source: i.source,
    status: 'preparing',
    name: i.name.slice(0, 120),
    options_json: JSON.stringify(
      i.source === 'archive' ? { versionPatterns: [...DEFAULT_VERSION_PATTERNS] } : {},
    ),
    preview_json: null,
    report_json: null,
    checkpoint_json: '[]',
    credentials_enc: i.credential ? encryptAtRest(ctx.config.secret, i.credential) : null,
    // Also when a staged archive is removed if it's never run.
    credentials_expire_at: isoIn(CREDENTIAL_DAYS * DAY),
    staging_key: i.source === 'archive' ? `${ulid()}.zip` : null,
    error: null,
    progress_json: '{}',
    locked_until: null,
    created_by: i.createdBy,
    created_at: now,
    started_at: null,
    finished_at: null,
    undone_at: null,
  };
  await ctx.db.insertInto('imports').values(row).execute();
  if (i.source === 'archive')
    await mkdir(path.dirname(stagingFile(ctx, row.id)), { recursive: true });
  return row;
}

async function fail(ctx: Ctx, id: string, err: unknown) {
  const message = (err as Error)?.message?.slice(0, 1000) ?? String(err);
  ctx.log.warn({ err, importId: id }, 'import failed');
  await ctx.db
    .updateTable('imports')
    .set({ status: 'failed', error: message, locked_until: null, finished_at: nowIso() })
    .where('id', '=', id)
    .execute();
}

/** Read the source (no file bytes) and compute the preview. Runs in the background. */
export async function prepare(ctx: Ctx, id: string) {
  const r = await importRow(ctx, id);
  if (!r) return;
  const source = sourceFor(ctx, r);
  try {
    const model = await source.read(async (p) => {
      await ctx.db
        .updateTable('imports')
        .set({ progress_json: JSON.stringify(p) })
        .where('id', '=', id)
        .execute();
    });
    await storeModel(ctx, id, model);
    const opts = json<ImportOptions>(r.options_json, {});
    const preview = await buildPreview(ctx, model, opts);
    await ctx.db
      .updateTable('imports')
      .set({
        status: 'ready',
        preview_json: JSON.stringify(preview),
        progress_json: JSON.stringify({ done: 0, total: 0, current: null }),
        error: null,
      })
      .where('id', '=', id)
      .execute();
  } catch (err) {
    await fail(ctx, id, err);
  } finally {
    await source.close?.();
  }
}

/** Recompute the preview after the options changed (the archive re-reads its grouping). */
export async function updateOptions(ctx: Ctx, r: ImportsTable, patch: Partial<ImportOptions>) {
  const opts = { ...json<ImportOptions>(r.options_json, {}), ...patch };
  await ctx.db
    .updateTable('imports')
    .set({ options_json: JSON.stringify(opts) })
    .where('id', '=', r.id)
    .execute();
  if (patch.versionPatterns && r.source === 'archive') {
    await prepare(ctx, r.id);
    return;
  }
  const preview = await buildPreview(ctx, await loadModel(ctx, r.id), opts);
  await ctx.db
    .updateTable('imports')
    .set({ preview_json: JSON.stringify(preview) })
    .where('id', '=', r.id)
    .execute();
}

/** Take the run lease. False when someone else holds it. */
async function lease(ctx: Ctx, id: string, from: string[]) {
  const now = nowIso();
  const r = await ctx.db
    .updateTable('imports')
    .set({ status: 'running', locked_until: isoIn(LEASE_MS), error: null })
    .where('id', '=', id)
    .where('status', 'in', from)
    .where((eb) => eb.or([eb('locked_until', 'is', null), eb('locked_until', '<', now)]))
    .executeTakeFirst();
  return Number(r.numUpdatedRows) === 1;
}

export async function startRun(ctx: Ctx, id: string, from = ['ready', 'failed']) {
  if (!(await lease(ctx, id, from))) return false;
  await ctx.db
    .updateTable('imports')
    .set({ started_at: nowIso() })
    .where('id', '=', id)
    .where('started_at', 'is', null)
    .execute();
  ctx.tasks.run('import', () => execute(ctx, id));
  return true;
}

async function execute(ctx: Ctx, id: string) {
  const r = await importRow(ctx, id);
  if (!r) return;
  let source: Source | null = null;
  try {
    source = sourceFor(ctx, r);
    await runImport(ctx, r, source);
    await finishFiles(ctx, r);
  } catch (err) {
    await fail(ctx, id, err);
  } finally {
    await source?.close?.();
  }
}

async function finishFiles(ctx: Ctx, r: ImportsTable) {
  await rm(stagingFile(ctx, r.id), { force: true });
}

export async function undo(ctx: Ctx, r: ImportsTable, actorId: string) {
  await ctx.db.updateTable('imports').set({ status: 'undoing' }).where('id', '=', r.id).execute();
  await undoImport(ctx, r.id, actorId);
}

export async function discard(ctx: Ctx, r: ImportsTable) {
  await rm(stagingFile(ctx, r.id), { force: true });
  await removeImportFiles(ctx, r.id);
  await ctx.db.deleteFrom('imports').where('id', '=', r.id).execute();
}

/**
 * Scheduler: resume runs whose lease ran out (the server restarted mid-run), and remove vendor
 * credentials and staged archives past their 7 days.
 */
export async function importTick(ctx: Ctx) {
  const now = nowIso();
  const stalled = await ctx.db
    .selectFrom('imports')
    .select('id')
    .where('status', '=', 'running')
    .where((eb) => eb.or([eb('locked_until', 'is', null), eb('locked_until', '<', now)]))
    .execute();
  for (const s of stalled) await startRun(ctx, s.id, ['running']);
  const expired = await ctx.db
    .selectFrom('imports')
    .select(['id', 'source'])
    .where('credentials_expire_at', '<', now)
    .where('status', '!=', 'running')
    .execute();
  for (const e of expired) {
    await ctx.db
      .updateTable('imports')
      .set({ credentials_enc: null, credentials_expire_at: null })
      .where('id', '=', e.id)
      .execute();
    if (e.source === 'archive') await rm(stagingFile(ctx, e.id), { force: true });
  }
}
