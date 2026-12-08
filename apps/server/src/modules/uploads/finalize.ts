// SPDX-License-Identifier: AGPL-3.0-only
// Turning a finished upload into a proof version (PRD §8.6 step 1): sniff the real type from
// the bytes, check for a duplicate, create the proof (or the next version), move the file into
// storage and queue the render. The main process reads only the first 4 KB of the file.
import { open, rm } from 'node:fs/promises';
import { canEditProjectContent } from '@opensuite/proof-shared';
import { noteActivity } from '../activity/service.js';
import { indexProof } from '../search/service.js';
import { applyDefaultTemplate } from '../templates/service.js';
import type { Ctx } from '../../context.js';
import type { UploadsTable, UsersTable } from '../../db/schema.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import { publishToProject, publishToProof } from '../../realtime/publish.js';
import { versionUploaded } from '../workflow/service.js';
import { projectFor } from '../projects/service.js';
import { kindFor, proofDto, publishProof, sourceKey, versionDto } from '../proofs/service.js';
import { classify } from '../render/sniff.js';
import { webhookEvents } from '../integrations/events.js';

export const UPLOAD_ERRORS = {
  unsupported_format:
    'We can’t review this kind of file yet. Upload an image (JPEG, PNG, WebP, GIF, TIFF, AVIF), an SVG, a PDF or an .ai file saved with PDF compatibility.',
  ai_no_pdf_compat:
    'This .ai file was saved without PDF compatibility. Save it again with “Create PDF Compatible File” turned on, then upload it.',
  gone: 'The proof or project for this upload no longer exists, or you no longer have access to it.',
  locked:
    'This proof was approved and locked, so it can’t take new versions. Ask a project manager to unlock it.',
} as const;

export interface FinalizeResult {
  error: { code: keyof typeof UPLOAD_ERRORS; message: string } | null;
}

export async function readHead(file: string, n = 4096) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const isUniqueViolation = (err: unknown) =>
  /unique|duplicate key/i.test(String((err as Error)?.message ?? ''));

const stripExt = (name: string) => name.replace(/\.[a-z0-9]{1,8}$/i, '').trim() || name;

async function failUpload(
  ctx: Ctx,
  row: UploadsTable,
  file: string,
  code: keyof typeof UPLOAD_ERRORS,
) {
  const error = { code, message: UPLOAD_ERRORS[code] };
  await rm(file, { force: true });
  await ctx.db
    .updateTable('uploads')
    .set({ status: 'failed', result_json: JSON.stringify({ error }), updated_at: nowIso() })
    .where('id', '=', row.id)
    .execute();
  return { error };
}

export async function finalizeUpload(
  ctx: Ctx,
  user: UsersTable,
  row: UploadsTable,
  file: string,
  sha256: string,
): Promise<FinalizeResult> {
  const c = classify(await readHead(file), row.filename);
  if (!c.ok) return failUpload(ctx, row, file, c.code);

  // Permissions can change during a long upload: check again.
  try {
    const pc = await projectFor(ctx, user, row.project_id);
    if (!canEditProjectContent(pc.actor, pc.access)) return failUpload(ctx, row, file, 'gone');
  } catch {
    return failUpload(ctx, row, file, 'gone');
  }
  if (row.proof_id) {
    const target = await ctx.db
      .selectFrom('proofs')
      .select('locked_at')
      .where('id', '=', row.proof_id)
      .executeTakeFirst();
    if (target?.locked_at) return failUpload(ctx, row, file, 'locked');
  }

  const now = nowIso();
  const isNewProof = !row.proof_id;
  const proofId = row.proof_id ?? ulid();
  const versionId = ulid();
  let number = 1;
  let duplicateOf: number | null = null;
  // Two versions finishing at once can race for the same number: retry on the unique index.
  for (let attempt = 0; ; attempt++) {
    try {
      await ctx.db.transaction().execute(async (trx) => {
        if (isNewProof) {
          await trx
            .insertInto('proofs')
            .values({
              id: proofId,
              project_id: row.project_id,
              folder_id: row.folder_id,
              name: stripExt(row.filename).slice(0, 120),
              description: '',
              kind: kindFor(c.format),
              status: 'draft',
              owner_id: user.id,
              current_version_id: null,
              due_at: null,
              on_new_version: 'restart_stage',
              locked_at: null,
              locked_by: null,
              created_at: now,
              updated_at: now,
            })
            .execute();
        } else {
          const proof = await trx
            .selectFrom('proofs')
            .select('id')
            .where('id', '=', proofId)
            .executeTakeFirst();
          if (!proof) throw new Error('gone');
          const dup = await trx
            .selectFrom('proof_versions')
            .select('number')
            .where('proof_id', '=', proofId)
            .where('sha256', '=', sha256)
            .orderBy('number', 'desc')
            .executeTakeFirst();
          duplicateOf = dup?.number ?? null;
          const max = await trx
            .selectFrom('proof_versions')
            .select((eb) => eb.fn.max('number').as('n'))
            .where('proof_id', '=', proofId)
            .executeTakeFirst();
          number = Number(max?.n ?? 0) + 1;
        }
        await trx
          .insertInto('proof_versions')
          .values({
            id: versionId,
            proof_id: proofId,
            number,
            source_key: sourceKey(proofId, number),
            sha256,
            size: Number(row.length),
            mime: c.mime,
            format: c.format,
            original_name: row.filename,
            note: row.note,
            uploaded_by: user.id,
            render_status: 'queued',
            render_error_code: null,
            render_error_detail: null,
            render_warnings: '[]',
            render_rev: null,
            page_count: 0,
            width: null,
            height: null,
            color_mode: null,
            icc_profile_name: null,
            dpi: null,
            bit_depth: null,
            page_sizes_json: '[]',
            media_json: null,
            text_indexed: 0,
            created_at: now,
          })
          .execute();
        await trx
          .updateTable('proofs')
          .set({ current_version_id: versionId, updated_at: now })
          .where('id', '=', proofId)
          .execute();
      });
      break;
    } catch (err) {
      if ((err as Error).message === 'gone') return failUpload(ctx, row, file, 'gone');
      if (!isNewProof && attempt < 4 && isUniqueViolation(err)) continue;
      throw err;
    }
  }

  await ctx.storage.putFile(sourceKey(proofId, number), file, c.mime, { move: true });
  await ctx.renders.enqueue(versionId);
  ctx.renders.kick();
  await ctx.db
    .updateTable('uploads')
    .set({
      status: 'done',
      proof_id: proofId,
      result_json: JSON.stringify({ proofId, versionId, versionNumber: number, duplicateOf }),
      updated_at: nowIso(),
    })
    .where('id', '=', row.id)
    .execute();

  await webhookEvents.versionEvent(
    ctx,
    isNewProof ? 'proof.created' : 'version.created',
    versionId,
  );
  await noteActivity(ctx, {
    projectId: row.project_id,
    proofId,
    actor: { type: 'user', id: user.id },
    type: isNewProof ? 'proof.created' : 'version.uploaded',
    data: { version: number, file: row.filename },
  });
  if (isNewProof) {
    await indexProof(ctx.db, proofId);
    await publishToProject(ctx, row.project_id, 'proof.created', {
      proof: await proofDto(ctx, proofId),
    });
    // The project's (or org's) default workflow template, applied as the uploader.
    await applyDefaultTemplate(ctx, proofId, user.id).catch((err) =>
      ctx.log.warn({ err, proofId }, 'default workflow template not applied'),
    );
  } else {
    await publishToProof(ctx, { id: proofId, project_id: row.project_id }, 'version.created', {
      version: await versionDto(ctx, versionId),
    });
    await versionUploaded(ctx, proofId, versionId, user.id);
    await publishProof(ctx, proofId, 'proof.updated');
  }
  return { error: null };
}
