// SPDX-License-Identifier: AGPL-3.0-only
// Approval certificates (PRD D-8, Appendix A): a PDF of a proof's decisions, stage history and
// version hashes, with a thumbnail per version. Each certificate is stored with a SHA-256 digest
// of the record it shows; /verify/<id> shows the live record and whether it still matches.
//
// The PDF uses the standard Helvetica and Courier fonts (WinAnsi): characters outside that set
// print as "?", and the verification page shows the exact record. Thumbnails are converted to
// JPEG in an isolated render worker (ADR 0007).
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { product } from '@opensuite/brand';
import {
  ruleLabel,
  type CertificateRecord,
  type Outcome,
  type ProofStatus,
  type Rule,
  type StageStatus,
} from '@opensuite/proof-shared';
import {
  PDFDocument,
  rgb,
  StandardFonts,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from 'pdf-lib';
import type { Ctx } from '../../context.js';
import type { DecisionsTable } from '../../db/schema.js';
import { notFound } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import { noteActivity } from '../activity/service.js';
import { runIsolated } from '../render/runner.js';
import { DECISION_LABEL, toDecisionRecord } from '../workflow/service.js';

type Body = Omit<CertificateRecord, 'id' | 'createdAt' | 'createdBy' | 'digest' | 'matches'>;

const STATUS_LABEL: Record<ProofStatus, string> = {
  draft: 'Draft',
  in_review: 'In review',
  changes_required: 'Changes required',
  approved_with_changes: 'Approved with changes',
  approved: 'Approved',
};
const OUTCOME_LABEL: Record<Outcome, string> = {
  approved: 'Approved',
  approved_with_changes: 'Approved with changes',
  changes_required: 'Changes required',
};
const STAGE_LABEL: Record<StageStatus, string> = {
  pending: 'Not started',
  active: 'In progress',
  complete: 'Complete',
  skipped: 'Skipped',
};

/** The record as it is now (internal view: emails, IPs and user agents included). */
export async function buildRecord(
  ctx: Ctx,
  proofId: string,
  versionId: string | null,
): Promise<Body> {
  const proof = await ctx.db
    .selectFrom('proofs')
    .innerJoin('projects', 'projects.id', 'proofs.project_id')
    .select(['proofs.id', 'proofs.name', 'proofs.status', 'projects.name as project_name'])
    .where('proofs.id', '=', proofId)
    .executeTakeFirst();
  if (!proof) throw notFound('Proof');
  let vq = ctx.db
    .selectFrom('proof_versions')
    .innerJoin('users', 'users.id', 'proof_versions.uploaded_by')
    .select([
      'proof_versions.id',
      'proof_versions.number',
      'proof_versions.original_name',
      'proof_versions.size',
      'proof_versions.sha256',
      'proof_versions.created_at',
      'users.display_name',
    ])
    .where('proof_versions.proof_id', '=', proofId)
    .orderBy('proof_versions.number');
  if (versionId) vq = vq.where('proof_versions.id', '=', versionId);
  const versions = await vq.execute();
  if (versionId && !versions.length) throw notFound('Version');
  const stages = await ctx.db
    .selectFrom('proof_stages')
    .selectAll()
    .where('proof_id', '=', proofId)
    .orderBy('position')
    .execute();
  let dq = ctx.db.selectFrom('decisions').selectAll().where('proof_id', '=', proofId).orderBy('id');
  if (versionId) dq = dq.where('version_id', '=', versionId);
  const rows: DecisionsTable[] = await dq.execute();
  const recorders = new Map(
    (rows.some((r) => r.recorded_by_user_id)
      ? await ctx.db
          .selectFrom('users')
          .select(['id', 'display_name'])
          .where(
            'id',
            'in',
            rows.map((r) => r.recorded_by_user_id).filter((x): x is string => !!x),
          )
          .execute()
      : []
    ).map((u) => [u.id, u.display_name]),
  );
  return {
    orgName: ctx.settings.get().name,
    proof: {
      id: proof.id,
      name: proof.name,
      projectName: proof.project_name,
      status: proof.status as ProofStatus,
    },
    versionId,
    versions: versions.map((v) => ({
      id: v.id,
      number: v.number,
      originalName: v.original_name,
      size: Number(v.size),
      sha256: v.sha256,
      uploadedBy: v.display_name,
      createdAt: v.created_at,
    })),
    stages: stages.map((s) => ({
      name: s.name,
      rule: s.rule as Rule,
      quorumN: s.quorum_n,
      status: s.status as StageStatus,
      outcome: (s.outcome as Outcome | null) ?? null,
      startedAt: s.started_at,
      completedAt: s.completed_at,
    })),
    decisions: rows.map((r) =>
      toDecisionRecord(r, true, recorders.get(r.recorded_by_user_id ?? '')),
    ),
  };
}

/**
 * What the digest covers: the evidence, not presentation. IP addresses are left out (retention
 * truncates them) and so are display names that people can change.
 */
export function digestOf(b: Body) {
  const canonical = {
    proof: b.proof.id,
    versionId: b.versionId,
    versions: b.versions.map((v) => [v.id, v.number, v.sha256, v.size]),
    stages: b.stages.map((s) => [s.name, s.rule, s.quorumN, s.status, s.outcome, s.completedAt]),
    decisions: b.decisions.map((d) => [
      d.id,
      d.versionId,
      d.versionSha256,
      d.stageName,
      d.principalType,
      d.principalId,
      d.decision,
      d.note,
      d.openThreadsCount,
      d.createdAt,
      d.supersededBy,
      d.recordedBy?.id ?? null,
      d.onBehalfReason,
    ]),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

const keyOf = (proofId: string, id: string) => `proofs/${proofId}/certificates/${id}.pdf`;

/** A JPEG thumbnail of a version (page 1 thumbnail or video poster), or null. */
async function thumbnailJpeg(ctx: Ctx, versionId: string, dir: string): Promise<Buffer | null> {
  const r = await ctx.db
    .selectFrom('renditions')
    .select(['storage_key', 'kind'])
    .where('version_id', '=', versionId)
    .where('kind', 'in', ['thumb', 'poster'])
    .orderBy('page')
    .executeTakeFirst();
  if (!r) return null;
  const sub = await mkdtemp(path.join(dir, 't-'));
  const src = path.join(sub, 'src');
  try {
    await pipeline(await ctx.storage.get(r.storage_key), createWriteStream(src));
    const out = await runIsolated(
      {
        renderer: 'jpeg',
        format: 'webp',
        src,
        outDir: sub,
        limits: { maxInputMp: 64, maxPdfPages: 1 },
      },
      { timeoutS: 30, memoryMb: Math.min(512, ctx.config.render.memoryMb) },
      () => {},
    );
    return await readFile(path.join(sub, out.files[0]!.path));
  } catch (err) {
    ctx.log.warn({ err, versionId }, 'certificate thumbnail failed');
    return null;
  }
}

// WinAnsi: what the standard PDF fonts can show. Anything else prints as "?".
const WIN_ANSI_EXTRA = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ']);
export function pdfSafe(s: string) {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    out +=
      (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)
        ? ch
        : c === 0x0a || c === 0x09
          ? ' '
          : '?';
  }
  return out;
}

const fmt = (iso: string | null, tz?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  const utc = `${iso.slice(0, 16).replace('T', ' ')} UTC`;
  if (!tz || tz === 'UTC') return utc;
  try {
    const local = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d);
    return `${utc} (${local} ${tz})`;
  } catch {
    return utc;
  }
};
const size = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(2)} GB`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1)} MB`
      : `${Math.max(1, Math.round(n / 1e3))} KB`;

class Writer {
  page!: PDFPage;
  y = 0;
  pages: PDFPage[] = [];
  readonly W = 595.28;
  readonly H = 841.89;
  readonly M = 50;
  constructor(
    private doc: PDFDocument,
    public f: { regular: PDFFont; bold: PDFFont; mono: PDFFont },
  ) {
    this.add();
  }
  add() {
    this.page = this.doc.addPage([this.W, this.H]);
    this.pages.push(this.page);
    this.y = this.H - this.M;
  }
  need(h: number) {
    if (this.y - h < this.M + 40) this.add();
  }
  wrap(text: string, font: PDFFont, sz: number, width: number) {
    const words = pdfSafe(text).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, sz) <= width) line = next;
      else {
        if (line) lines.push(line);
        // A single word wider than the line (a hash): hard-break it.
        let rest = w;
        while (font.widthOfTextAtSize(rest, sz) > width) {
          let n = rest.length;
          while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), sz) > width) n--;
          lines.push(rest.slice(0, n));
          rest = rest.slice(n);
        }
        line = rest;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  }
  text(
    s: string,
    o: { font?: PDFFont; size?: number; x?: number; width?: number; gray?: boolean } = {},
  ) {
    const font = o.font ?? this.f.regular;
    const sz = o.size ?? 10;
    const x = o.x ?? this.M;
    const width = o.width ?? this.W - x - this.M;
    for (const line of this.wrap(s, font, sz, width)) {
      this.need(sz + 4);
      this.page.drawText(line, {
        x,
        y: this.y - sz,
        size: sz,
        font,
        color: o.gray ? rgb(0.35, 0.35, 0.35) : rgb(0, 0, 0),
      });
      this.y -= sz + 4;
    }
  }
  gap(h = 8) {
    this.y -= h;
  }
  rule() {
    this.need(10);
    this.page.drawLine({
      start: { x: this.M, y: this.y },
      end: { x: this.W - this.M, y: this.y },
      thickness: 0.5,
      color: rgb(0.75, 0.75, 0.75),
    });
    this.gap(10);
  }
  heading(s: string) {
    this.gap(6);
    this.need(40);
    this.text(s, { font: this.f.bold, size: 13 });
    this.gap(2);
  }
}

export async function renderPdf(
  ctx: Ctx,
  id: string,
  createdAt: string,
  createdBy: { name: string; timezone: string },
  b: Body,
  thumbs: Map<string, Buffer | null>,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const title = `Approval certificate: ${b.proof.name}`;
  doc.setTitle(pdfSafe(title));
  doc.setAuthor(pdfSafe(b.orgName || product.name));
  doc.setCreator(product.name);
  doc.setProducer(product.name);
  doc.setCreationDate(new Date(createdAt));
  doc.setLanguage('en');
  const w = new Writer(doc, {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    mono: await doc.embedFont(StandardFonts.Courier),
  });

  w.text([b.orgName, product.name].filter(Boolean).join(' · '), { gray: true, size: 9 });
  w.gap(4);
  w.text('Approval certificate', { font: w.f.bold, size: 20 });
  w.gap(4);
  w.text(b.proof.name, { font: w.f.bold, size: 14 });
  w.text(`Project: ${b.proof.projectName}`);
  w.text(`Status: ${STATUS_LABEL[b.proof.status]}`);
  w.text(
    b.versionId
      ? `Covers version ${b.versions[0]?.number ?? ''} only`
      : `Covers all ${b.versions.length} version${b.versions.length === 1 ? '' : 's'}`,
  );
  w.gap(4);
  w.text(`Certificate ${id}`, { font: w.f.mono, size: 9 });
  w.text(`Generated ${fmt(createdAt, createdBy.timezone)} by ${createdBy.name}`, {
    size: 9,
    gray: true,
  });
  w.gap(4);
  w.rule();

  w.heading('Versions');
  for (const v of b.versions) {
    const jpeg = thumbs.get(v.id);
    let img: PDFImage | null = null;
    if (jpeg) img = await doc.embedJpg(jpeg).catch(() => null);
    const box = 96;
    const h = img ? Math.max(box * (img.height / Math.max(img.width, img.height)), 40) : 0;
    w.need(Math.max(h, 64) + 8);
    const top = w.y;
    if (img) {
      const scale = box / Math.max(img.width, img.height);
      const iw = img.width * scale;
      const ih = img.height * scale;
      w.page.drawImage(img, { x: w.M, y: top - ih, width: iw, height: ih });
      w.page.drawRectangle({
        x: w.M,
        y: top - ih,
        width: iw,
        height: ih,
        borderColor: rgb(0.8, 0.8, 0.8),
        borderWidth: 0.5,
      });
    }
    const x = img ? w.M + box + 14 : w.M;
    w.text(`Version ${v.number}: ${v.originalName}`, { font: w.f.bold, x });
    w.text(`${size(v.size)} · uploaded by ${v.uploadedBy}, ${fmt(v.createdAt)}`, { x, size: 9 });
    w.text('SHA-256', { x, size: 8, gray: true });
    w.text(v.sha256, { x, font: w.f.mono, size: 8 });
    w.y = Math.min(w.y, top - h) - 10;
  }

  w.heading('Review stages');
  if (!b.stages.length) w.text('This proof hasn’t been sent for review.', { gray: true });
  for (const s of b.stages) {
    w.need(30);
    w.text(`${s.name} · ${ruleLabel(s.rule, s.quorumN)}`, { font: w.f.bold });
    w.text(
      `${STAGE_LABEL[s.status]}${s.outcome ? `: ${OUTCOME_LABEL[s.outcome]}` : ''} · started ${fmt(s.startedAt)} · finished ${fmt(s.completedAt)}`,
      { size: 9 },
    );
    w.gap(4);
  }

  w.heading('Decisions');
  if (!b.decisions.length) w.text('No decisions yet.', { gray: true });
  for (const d of b.decisions) {
    w.need(54);
    const who =
      d.principalType === 'guest' ? 'verified guest' : d.imported ? 'imported' : 'team member';
    w.text(`${d.name}${d.email ? ` <${d.email}>` : ''} (${who})`, { font: w.f.bold });
    w.text(
      `${DECISION_LABEL[d.decision]} · version ${d.versionNumber} · ${d.stageName} · ${fmt(d.createdAt)}`,
    );
    w.text(
      `${d.openThreadsCount} open comment${d.openThreadsCount === 1 ? '' : 's'} at the time${d.ip ? ` · IP ${d.ip}` : ''}${d.supersededBy ? ' · replaced by a later decision' : ''}`,
      { size: 9, gray: true },
    );
    if (d.recordedBy)
      w.text(
        `Recorded by ${d.recordedBy.name} on behalf of ${d.name}${d.onBehalfReason ? `: ${d.onBehalfReason}` : ''}`,
        { size: 9 },
      );
    if (d.note) w.text(`Note: ${d.note}`, { size: 9 });
    w.text(`Version SHA-256 ${d.versionSha256}`, { font: w.f.mono, size: 7, gray: true });
    w.gap(6);
  }

  const verify = `${ctx.config.publicUrl}/verify/${id}`;
  w.pages.forEach((p, i) => {
    const foot = [
      `This document records decisions made in ${product.name}. It is not an electronic signature.`,
      `Check the live record: ${verify}`,
    ];
    foot.forEach((line, j) =>
      p.drawText(pdfSafe(line), {
        x: w.M,
        y: 34 - j * 11,
        size: 8,
        font: w.f.regular,
        color: rgb(0.35, 0.35, 0.35),
      }),
    );
    const n = `${i + 1} / ${w.pages.length}`;
    p.drawText(n, {
      x: w.W - w.M - w.f.regular.widthOfTextAtSize(n, 8),
      y: 34,
      size: 8,
      font: w.f.regular,
      color: rgb(0.35, 0.35, 0.35),
    });
  });
  return doc.save();
}

export async function createCertificate(
  ctx: Ctx,
  proofId: string,
  versionId: string | null,
  user: { id: string; display_name: string; timezone: string },
): Promise<CertificateRecord> {
  const body = await buildRecord(ctx, proofId, versionId);
  const id = ulid();
  const createdAt = nowIso();
  const digest = digestOf(body);
  await mkdir(path.join(ctx.config.dataDir, 'tmp'), { recursive: true });
  const dir = await mkdtemp(path.join(ctx.config.dataDir, 'tmp', 'cert-'));
  try {
    const thumbs = new Map<string, Buffer | null>();
    for (const v of body.versions) thumbs.set(v.id, await thumbnailJpeg(ctx, v.id, dir));
    const pdf = await renderPdf(
      ctx,
      id,
      createdAt,
      { name: user.display_name, timezone: user.timezone },
      body,
      thumbs,
    );
    await ctx.storage.put(
      keyOf(proofId, id),
      Readable.from(Buffer.from(pdf)),
      pdf.length,
      'application/pdf',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await ctx.db
    .insertInto('certificates')
    .values({
      id,
      proof_id: proofId,
      version_id: versionId,
      created_by: user.id,
      created_at: createdAt,
      digest,
    })
    .execute();
  const proof = await ctx.db
    .selectFrom('proofs')
    .select('project_id')
    .where('id', '=', proofId)
    .executeTakeFirstOrThrow();
  await noteActivity(ctx, {
    projectId: proof.project_id,
    proofId,
    actor: { type: 'user', id: user.id },
    type: 'certificate.created',
    data: {
      certificateId: id,
      versionNumber: versionId ? (body.versions[0]?.number ?? null) : null,
    },
  });
  return { ...body, id, createdAt, createdBy: user.display_name, digest, matches: true };
}

/** A stored certificate with the live record and whether it still matches the digest. */
export async function certificateRecord(
  ctx: Ctx,
  id: string,
): Promise<CertificateRecord & { proofId: string }> {
  const c = await ctx.db
    .selectFrom('certificates')
    .innerJoin('users', 'users.id', 'certificates.created_by')
    .select([
      'certificates.id',
      'certificates.proof_id',
      'certificates.version_id',
      'certificates.created_at',
      'certificates.digest',
      'users.display_name',
    ])
    .where('certificates.id', '=', id)
    .executeTakeFirst();
  if (!c) throw notFound('Certificate');
  const body = await buildRecord(ctx, c.proof_id, c.version_id);
  return {
    ...body,
    id: c.id,
    proofId: c.proof_id,
    createdAt: c.created_at,
    createdBy: c.display_name,
    digest: c.digest,
    matches: digestOf(body) === c.digest,
  };
}

export const certificateKey = keyOf;
