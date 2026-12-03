// SPDX-License-Identifier: AGPL-3.0-only
// Proofs and their immutable version stacks (PRD O-3, U-3, U-5). Versions are created only from
// finished uploads (modules/uploads); rendering happens in the queue (modules/render).
import type {
  PageAssets,
  Proof,
  ProofKind,
  RenderErrorCode,
  RenderStatus,
  Size,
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
import { rendererFor, type Format } from '../render/sniff.js';

export const API = '/api/v1';

export const sourceKey = (proofId: string, n: number) => `proofs/${proofId}/v${n}/source`;
export const renditionPrefix = (proofId: string, n: number, rev: string) =>
  `proofs/${proofId}/v${n}/r/${rev}/`;

export function viewerFor(format: string): ViewerKind {
  const r = rendererFor(format as Format);
  return r === 'pdf' ? 'pdf' : r ? 'image' : 'none';
}

export function kindFor(format: string): ProofKind {
  return format === 'pdf' ? 'pdf' : 'image';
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
  const pages: PageAssets[] = sizes.map((s, page) => ({
    w: s.w,
    h: s.h,
    preview: url('preview', page),
    thumb: url('thumb', page),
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
    viewer: viewerFor(row.format),
    pageCount: row.page_count,
    width: row.width,
    height: row.height,
    colorMode: row.color_mode,
    iccProfileName: row.icc_profile_name,
    dpi: row.dpi,
    bitDepth: row.bit_depth,
    pages,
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

/** Originals and renditions are removed after the rows (a failure leaves only orphaned files). */
export async function deleteProofFiles(ctx: Ctx, proofId: string) {
  await ctx.storage
    .deletePrefix(`proofs/${proofId}/`)
    .catch((err) => ctx.log.warn({ err, proofId }, 'could not delete proof files'));
}
