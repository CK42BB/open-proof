// SPDX-License-Identifier: AGPL-3.0-only
// Proofs and their immutable version stacks (PRD O-3, U-3, U-5). Versions are created only from
// finished uploads (modules/uploads); rendering happens in the queue (modules/render).
import type {
  Label,
  MediaAssets,
  MediaInfo,
  PageAssets,
  Proof,
  ProofKind,
  RenderErrorCode,
  RenderStatus,
  Size,
  SpriteSheet,
  Version,
  ViewerKind,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type {
  ProofsTable,
  ProofVersionsTable,
  RenditionsTable,
  UsersTable,
} from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { publishToProof } from '../../realtime/publish.js';
import { projectFor, type ProjectContext } from '../projects/service.js';
import { AUDIO_FORMATS, rendererFor, type Format } from '../render/sniff.js';

export const API = '/api/v1';

export const sourceKey = (proofId: string, n: number) => `proofs/${proofId}/v${n}/source`;
export const renditionPrefix = (proofId: string, n: number, rev: string) =>
  `proofs/${proofId}/v${n}/r/${rev}/`;

/** Audio or video: by the tracks found, else by the container's usual use. */
const isAudio = (format: string, media: MediaInfo | null) =>
  media ? !media.hasVideo : AUDIO_FORMATS.has(format as Format);

export function viewerFor(format: string, media: MediaInfo | null = null): ViewerKind {
  const r = rendererFor(format as Format);
  if (r === 'media') return isAudio(format, media) ? 'audio' : 'video';
  return r === 'pdf' ? 'pdf' : r ? 'image' : 'none';
}

export function kindFor(format: string, media: MediaInfo | null = null): ProofKind {
  const r = rendererFor(format as Format);
  if (r === 'media') return isAudio(format, media) ? 'audio' : 'video';
  if (r === 'psd') return 'design';
  return format === 'pdf' ? 'pdf' : 'image';
}

function mediaAssetsOf(row: ProofVersionsTable, renditions: RenditionsTable[]): MediaAssets | null {
  const url = (r: RenditionsTable | undefined) => (r ? renditionUrl(row.id, r.storage_key) : null);
  const sprites: SpriteSheet[] = [];
  let interval: number | null = null;
  for (const r of renditions.filter((x) => x.kind === 'sprite').sort((a, b) => a.page - b.page)) {
    const m = json<Record<string, number>>(r.meta_json, {});
    interval = m.intervalMs ?? interval;
    sprites.push({
      url: url(r)!,
      cols: m.cols ?? 10,
      rows: m.rows ?? 10,
      count: m.count ?? 0,
      tileW: m.tileW ?? 160,
      tileH: m.tileH ?? 90,
      first: m.first ?? 0,
    });
  }
  return {
    poster: url(renditions.find((r) => r.kind === 'poster')),
    sprites,
    spriteIntervalMs: interval,
    peaks: url(renditions.find((r) => r.kind === 'peaks')),
    proxy: url(renditions.find((r) => r.kind === 'proxy')),
  };
}

const renditionUrl = (versionId: string, key: string) => {
  const at = key.indexOf('/r/');
  return `${API}/versions/${versionId}/r/${key.slice(at + 3)}`;
};

export function toVersion(row: ProofVersionsTable, renditions: RenditionsTable[]): Version {
  const sizes = json<Size[]>(row.page_sizes_json, []);
  const byKey = new Map<string, RenditionsTable>();
  for (const r of renditions) byKey.set(`${r.kind}:${r.page}`, r);
  const url = (kind: string, page: number) => {
    const r = byKey.get(`${kind}:${page}`);
    return r ? renditionUrl(row.id, r.storage_key) : null;
  };
  const media = json<MediaInfo | null>(row.media_json, null);
  const viewer = viewerFor(row.format, media);
  const timed = viewer === 'video' || viewer === 'audio';
  const poster = timed ? renditions.find((r) => r.kind === 'poster') : undefined;
  const pages: PageAssets[] = sizes.map((s, page) => ({
    w: s.w,
    h: s.h,
    // A video's page is its frame; the poster stands in for previews and thumbnails.
    preview: url('preview', page) ?? (poster ? renditionUrl(row.id, poster.storage_key) : null),
    thumb: url('thumb', page) ?? (poster ? renditionUrl(row.id, poster.storage_key) : null),
    tiles: url('tiles', page),
    text: url('text_layer', page),
  }));
  return {
    id: row.id,
    proofId: row.proof_id,
    number: row.number,
    sha256: row.sha256,
    size: Number(row.size),
    mime: row.mime,
    originalName: row.original_name,
    note: row.note,
    uploadedBy: row.uploaded_by,
    renderStatus: row.render_status as RenderStatus,
    renderError: row.render_error_code
      ? {
          code: row.render_error_code as RenderErrorCode,
          detail: json<Record<string, unknown>>(row.render_error_detail, {}),
        }
      : null,
    renderWarnings: json(row.render_warnings, []),
    viewer,
    pageCount: row.page_count,
    width: row.width,
    height: row.height,
    colorMode: row.color_mode,
    iccProfileName: row.icc_profile_name,
    dpi: row.dpi,
    bitDepth: row.bit_depth,
    pages,
    media,
    mediaAssets: timed ? mediaAssetsOf(row, renditions) : null,
    playUrl: timed ? `${API}/versions/${row.id}/play` : null,
    sourceUrl: `${API}/versions/${row.id}/source`,
    createdAt: row.created_at,
  };
}

async function renditionsFor(ctx: Ctx, versions: ProofVersionsTable[]) {
  const out = new Map<string, RenditionsTable[]>();
  const ids = versions.map((v) => v.id);
  for (const id of ids) out.set(id, []);
  if (!ids.length) return out;
  const rows = await ctx.db
    .selectFrom('renditions')
    .selectAll()
    .where('version_id', 'in', ids)
    .execute();
  for (const r of rows) out.get(r.version_id)?.push(r);
  return out;
}

export async function toVersions(ctx: Ctx, rows: ProofVersionsTable[]): Promise<Version[]> {
  const r = await renditionsFor(ctx, rows);
  return rows.map((v) => toVersion(v, r.get(v.id)!));
}

export async function versionDto(ctx: Ctx, versionId: string): Promise<Version> {
  const row = await ctx.db
    .selectFrom('proof_versions')
    .selectAll()
    .where('id', '=', versionId)
    .executeTakeFirstOrThrow();
  return (await toVersions(ctx, [row]))[0]!;
}

/** Proof DTOs for many rows at once (lists of hundreds stay a handful of queries). */
export async function toProofs(
  ctx: Ctx,
  rows: ProofsTable[],
  /** False for guests: counts include only everyone-visible threads. */
  internal = true,
): Promise<Proof[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const currentIds = rows.map((r) => r.current_version_id).filter((x): x is string => !!x);
  const current = currentIds.length
    ? await ctx.db.selectFrom('proof_versions').selectAll().where('id', 'in', currentIds).execute()
    : [];
  const versions = new Map((await toVersions(ctx, current)).map((v) => [v.id, v]));
  const vc = await ctx.db
    .selectFrom('proof_versions')
    .select(['proof_id', (eb) => eb.fn.countAll<number>().as('n')])
    .where('proof_id', 'in', ids)
    .groupBy('proof_id')
    .execute();
  let openQ = ctx.db
    .selectFrom('threads')
    .select(['version_id', (eb) => eb.fn.countAll<number>().as('n')])
    .where('version_id', 'in', currentIds)
    .where('status', '=', 'open');
  if (!internal) openQ = openQ.where('visibility', '=', 'everyone');
  const open = currentIds.length ? await openQ.groupBy('version_id').execute() : [];
  const labelRows = await ctx.db
    .selectFrom('proof_labels')
    .innerJoin('labels', 'labels.id', 'proof_labels.label_id')
    .select(['proof_labels.proof_id', 'labels.id', 'labels.name', 'labels.color'])
    .where('proof_labels.proof_id', 'in', ids)
    .orderBy('labels.name')
    .execute();
  const labels = new Map<string, Label[]>();
  for (const l of labelRows)
    labels.set(l.proof_id, [
      ...(labels.get(l.proof_id) ?? []),
      { id: l.id, name: l.name, color: l.color },
    ]);
  const vcount = new Map(vc.map((r) => [r.proof_id, Number(r.n)]));
  const ocount = new Map(open.map((r) => [r.version_id, Number(r.n)]));
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    folderId: r.folder_id,
    name: r.name,
    description: r.description,
    kind: r.kind as ProofKind,
    status: r.status as Proof['status'],
    ownerId: r.owner_id,
    dueAt: r.due_at,
    lockedAt: r.locked_at,
    currentVersion: r.current_version_id ? (versions.get(r.current_version_id) ?? null) : null,
    versionCount: vcount.get(r.id) ?? 0,
    openThreadCount: r.current_version_id ? (ocount.get(r.current_version_id) ?? 0) : 0,
    labels: labels.get(r.id) ?? [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function proofDto(ctx: Ctx, proofId: string, internal = true): Promise<Proof> {
  const row = await ctx.db
    .selectFrom('proofs')
    .selectAll()
    .where('id', '=', proofId)
    .executeTakeFirstOrThrow();
  return (await toProofs(ctx, [row], internal))[0]!;
}

export interface ProofContext extends ProjectContext {
  proof: ProofsTable;
}

/** The proof and the caller's project access, or 404 (existence is a secret). */
export async function proofFor(ctx: Ctx, user: UsersTable, proofId: string): Promise<ProofContext> {
  const proof = await ctx.db
    .selectFrom('proofs')
    .selectAll()
    .where('id', '=', proofId)
    .executeTakeFirst();
  if (!proof) throw notFound('Proof');
  const pc = await projectFor(ctx, user, proof.project_id).catch(() => {
    throw notFound('Proof');
  });
  return { ...pc, proof };
}

export interface VersionContext extends ProofContext {
  version: ProofVersionsTable;
}

export async function versionFor(
  ctx: Ctx,
  user: UsersTable,
  versionId: string,
): Promise<VersionContext> {
  const version = await ctx.db
    .selectFrom('proof_versions')
    .selectAll()
    .where('id', '=', versionId)
    .executeTakeFirst();
  if (!version) throw notFound('Version');
  const pc = await proofFor(ctx, user, version.proof_id).catch(() => {
    throw notFound('Version');
  });
  return { ...pc, version };
}

/** Proof events to everyone who can see the proof; guests get their own counts. */
export async function publishProof(
  ctx: Ctx,
  proofId: string,
  type: 'proof.created' | 'proof.updated',
) {
  const proof = await proofDto(ctx, proofId);
  const ref = { id: proof.id, project_id: proof.projectId };
  let guestView: Proof | null = null;
  await publishToProof(
    ctx,
    ref,
    type,
    { proof },
    {
      forGuest: async () => ({ proof: (guestView ??= await proofDto(ctx, proofId, false)) }),
    },
  );
}

/**
 * Delete proofs' rows. Most child rows cascade from `proofs`, but comments and their revisions
 * have no foreign key (0002), so they're removed here first.
 */
export async function deleteProofRows(ctx: Ctx, proofIds: string[]) {
  if (!proofIds.length) return;
  const threads = ctx.db.selectFrom('threads').select('id').where('proof_id', 'in', proofIds);
  const comments = ctx.db.selectFrom('comments').select('id').where('thread_id', 'in', threads);
  await ctx.db.deleteFrom('comment_revisions').where('comment_id', 'in', comments).execute();
  await ctx.db.deleteFrom('comments').where('thread_id', 'in', threads).execute();
  await ctx.db.deleteFrom('proofs').where('id', 'in', proofIds).execute();
}

/** Originals and renditions are removed after the rows (a failure leaves only orphaned files). */
export async function deleteProofFiles(ctx: Ctx, proofId: string) {
  await ctx.storage
    .deletePrefix(`proofs/${proofId}/`)
    .catch((err) => ctx.log.warn({ err, proofId }, 'could not delete proof files'));
}
