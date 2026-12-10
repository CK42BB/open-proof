// SPDX-License-Identifier: AGPL-3.0-only
// The import engine (PRD M-5, §9; skill proof-importers §1): preview → run → report → undo, for
// every source. Shape follows Chat apps/server/src/modules/migration/engine.ts @ f8ce681.
//
//  - People: existing users matched by email; everyone else becomes a guest (outside reviewers,
//    and internal people without an account here, reported so an admin can invite them).
//  - Files go through the same checks as uploads (type sniffed from the bytes, size limit, SHA-256)
//    and are queued for previews.
//  - Comments keep their original authors and times. Positions in the source's own units that we
//    can't convert exactly become a pin at the centre, flagged "approximate" (PRD §9 rule 4).
//  - Decisions are historical records: `imported`, the SHA-256 of the imported file, the original
//    time and a snapshot of the person (PRD §9 rule 3). They sit in a completed stage named after
//    the source's stage ("Imported review" when it has none).
//  - Everything created is listed in `import_map`, so undo removes exactly that, and a run that
//    stopped (restart, crash) resumes at the first project it hadn't finished.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  deriveStatus,
  type Decision,
  type ImportPreview,
  type ImportPreviewPerson,
  type ImportReport,
  type Outcome,
  type StageStatus,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { ImportsTable } from '../../db/schema.js';
import { sha256 } from '../../lib/crypto.js';
import { ulid } from '../../lib/ids.js';
import { isoIn, nowIso } from '../../lib/time.js';
import { audit } from '../admin/audit.js';
import { deleteProject } from '../projects/routes.js';
import { deleteProofFiles, deleteProofRows, kindFor, sourceKey } from '../proofs/service.js';
import { classify } from '../render/sniff.js';
import { indexComment, indexProof } from '../search/service.js';
import { readHead } from '../uploads/finalize.js';
import {
  countProject,
  type SrcModel,
  type SrcPerson,
  type SrcProject,
  type Source,
} from './model.js';

export interface ImportOptions {
  versionPatterns?: string[];
  /** Source project ids to import; absent: all. */
  projects?: string[];
  /** Person key → user id here, or 'guest'. */
  people?: Record<string, string>;
  /** Put everything into this existing project (folders per source project). */
  intoProjectId?: string | null;
  /** Archive from a folder on the server (admin CLI only). */
  folderPath?: string;
}

export const IMPORTED_STAGE = 'Imported review';
const LEASE_MS = 2 * 60_000;
const modelKey = (id: string) => `imports/${id}/model.json`;
export const stagingKey = (id: string) => `imports/${id}/archive.zip`;

// ----- Model storage -----

export async function storeModel(ctx: Ctx, importId: string, model: SrcModel) {
  const body = Buffer.from(JSON.stringify(model));
  const { Readable } = await import('node:stream');
  await ctx.storage.put(modelKey(importId), Readable.from([body]), body.length, 'application/json');
}

export async function loadModel(ctx: Ctx, importId: string): Promise<SrcModel> {
  const chunks: Buffer[] = [];
  for await (const c of await ctx.storage.get(modelKey(importId))) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as SrcModel;
}

export async function removeImportFiles(ctx: Ctx, importId: string) {
  await ctx.storage.deletePrefix(`imports/${importId}/`).catch(() => {});
}

// ----- Preview -----

async function defaultMapping(ctx: Ctx, people: SrcPerson[]) {
  const emails = people.map((p) => p.email?.toLowerCase()).filter((e): e is string => !!e);
  const users = emails.length
    ? await ctx.db
        .selectFrom('users')
        .select(['id', 'email'])
        .where('email', 'in', emails)
        .where('role', '!=', 'bot')
        .execute()
    : [];
  return new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
}

export async function buildPreview(
  ctx: Ctx,
  model: SrcModel,
  opts: ImportOptions,
): Promise<ImportPreview> {
  const byEmail = await defaultMapping(ctx, model.people);
  const selected = new Set(opts.projects ?? model.projects.map((p) => p.id));
  const people: ImportPreviewPerson[] = model.people.map((p) => {
    const auto = p.email ? byEmail.get(p.email.toLowerCase()) : undefined;
    return {
      key: p.key,
      name: p.name,
      email: p.email ?? null,
      internal: p.internal,
      mapTo: opts.people?.[p.key] ?? auto ?? 'guest',
      matchedBy: auto ? 'email' : null,
    };
  });
  let bytes = 0;
  const projects = model.projects.map((p) => {
    const c = countProject(p);
    if (selected.has(p.id)) bytes += c.bytes;
    const folderName = new Map(p.folders.map((f) => [f.id, f.name]));
    return {
      sourceId: p.id,
      name: p.name,
      ...(p.path !== undefined ? { path: p.path } : {}),
      ...c,
      selected: selected.has(p.id),
      sample: p.proofs.slice(0, 5).map((pr) => ({
        name: pr.name,
        folder: pr.folderId ? (folderName.get(pr.folderId) ?? '') : '',
        versions: pr.versions.map((v) => v.file.name),
      })),
    };
  });
  let freeBytes: number | null = null;
  if (ctx.storage.kind === 'local') {
    const s = await statfs(ctx.config.dataDir).catch(() => null);
    if (s) freeBytes = Number(s.bavail) * Number(s.bsize);
  }
  return {
    projects,
    people,
    unconvertible: model.unconvertible,
    bytes,
    freeBytes,
    versionPatterns: opts.versionPatterns ?? [],
  };
}

// ----- Run -----

type Ref = { type: 'user' | 'guest'; id: string; name: string; email: string };

interface RunState {
  ctx: Ctx;
  imp: ImportsTable;
  opts: ImportOptions;
  model: SrcModel;
  source: Source;
  report: ImportReport;
  seq: number;
  people: Map<string, Ref>;
  personByKey: Map<string, SrcPerson>;
  runner: Ref;
  done: number;
  total: number;
}

const emptyReport = (): ImportReport => ({
  created: {},
  matched: [],
  skipped: [],
  approximate: [],
  warnings: [],
});

async function mapEntity(s: RunState, type: string, id: string, sourceId: string) {
  await s.ctx.db
    .insertInto('import_map')
    .values({
      import_id: s.imp.id,
      seq: ++s.seq,
      entity_type: type,
      entity_id: id,
      source_id: sourceId,
      created_at: nowIso(),
    })
    .execute();
}

const bump = (r: ImportReport, k: string, n = 1) => (r.created[k] = (r.created[k] ?? 0) + n);

/** Placeholder address for people the source knows only by name (never mailed: `.invalid`). */
const placeholderEmail = (key: string) => `imported-${sha256(key).slice(0, 16)}@import.invalid`;

async function personRef(
  s: RunState,
  key: string | undefined,
  fallbackName?: string,
): Promise<Ref> {
  const k = key ?? `name:${fallbackName ?? 'Unknown'}`;
  const hit = s.people.get(k);
  if (hit) return hit;
  const p = s.personByKey.get(k) ?? {
    key: k,
    name: fallbackName ?? 'Unknown person',
    internal: false,
  };
  const target = s.opts.people?.[k];
  const { ctx } = s;
  if (target && target !== 'guest') {
    const u = await ctx.db
      .selectFrom('users')
      .select(['id', 'display_name', 'email'])
      .where('id', '=', target)
      .executeTakeFirst();
    if (u) {
      const ref: Ref = { type: 'user', id: u.id, name: u.display_name, email: u.email };
      s.people.set(k, ref);
      return ref;
    }
  }
  // Match by email when the mapping didn't say otherwise.
  if (!target && p.email) {
    const u = await ctx.db
      .selectFrom('users')
      .select(['id', 'display_name', 'email'])
      .where('email', '=', p.email.toLowerCase())
      .where('role', '!=', 'bot')
      .executeTakeFirst();
    if (u) {
      const ref: Ref = { type: 'user', id: u.id, name: u.display_name, email: u.email };
      s.people.set(k, ref);
      s.report.matched.push({ email: u.email, userId: u.id });
      return ref;
    }
  }
  const email = (p.email ?? placeholderEmail(k)).toLowerCase();
  const g = await ctx.db
    .selectFrom('guests')
    .select(['id', 'name', 'email'])
    .where('email', '=', email)
    .executeTakeFirst();
  let ref: Ref;
  if (g) ref = { type: 'guest', id: g.id, name: g.name, email: g.email };
  else {
    const id = ulid();
    await ctx.db
      .insertInto('guests')
      .values({
        id,
        email,
        name: p.name.slice(0, 80) || 'Unknown person',
        email_verified_at: null,
        coached_at: null,
        erased_at: null,
        created_at: nowIso(),
      })
      .execute();
    await mapEntity(s, 'guest', id, k);
    bump(s.report, 'guests');
    if (p.internal)
      s.report.warnings.push(
        `${p.name}${p.email ? ` <${p.email}>` : ''} was on your team in the source but has no account here, so their comments and decisions belong to a guest. Invite them to give them an account.`,
      );
    ref = { type: 'guest', id, name: p.name, email };
  }
  s.people.set(k, ref);
  return ref;
}

async function download(s: RunState, ref: string, name: string) {
  const tmpDir = path.join(s.ctx.config.dataDir, 'tmp', 'import');
  await mkdir(tmpDir, { recursive: true });
  const file = path.join(tmpDir, `${s.imp.id}-${ulid()}`);
  const limit = s.ctx.settings.get().maxUploadMb * 1024 * 1024;
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _e, cb) {
      size += chunk.length;
      if (size > limit)
        return cb(new Error(`larger than the ${s.ctx.settings.get().maxUploadMb} MB upload limit`));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(await s.source.open(ref), meter, createWriteStream(file));
  } catch (err) {
    await rm(file, { force: true });
    throw new Error(`${name}: ${(err as Error).message}`, { cause: err });
  }
  return { file, size, sha: hash.digest('hex') };
}

async function progress(s: RunState, current: string | null) {
  await s.ctx.db
    .updateTable('imports')
    .set({
      progress_json: JSON.stringify({ done: s.done, total: s.total, current }),
      locked_until: isoIn(LEASE_MS),
    })
    .where('id', '=', s.imp.id)
    .execute();
}

function outcomeOf(decisions: Decision[]): { status: StageStatus; outcome: Outcome | null } {
  if (decisions.includes('changes_required'))
    return { status: 'complete', outcome: 'changes_required' };
  if (decisions.includes('approved_with_changes'))
    return { status: 'complete', outcome: 'approved_with_changes' };
  if (decisions.includes('approved')) return { status: 'complete', outcome: 'approved' };
  return { status: 'skipped', outcome: null };
}

async function importProject(s: RunState, p: SrcProject) {
  const { ctx } = s;
  const pre = `${p.id}:`;
  const now = nowIso();
  let projectId: string;
  let rootFolder: string | null = null;
  if (s.opts.intoProjectId) {
    projectId = s.opts.intoProjectId;
    // One folder per source project keeps several sources apart in one project.
    rootFolder = ulid();
    await ctx.db
      .insertInto('folders')
      .values({
        id: rootFolder,
        project_id: projectId,
        parent_id: null,
        name: p.name.slice(0, 120),
        position: 0,
        created_at: now,
      })
      .execute();
    await mapEntity(s, 'folder', rootFolder, `${pre}${p.id}`);
  } else {
    projectId = ulid();
    await ctx.db
      .insertInto('projects')
      .values({
        id: projectId,
        name: p.name.slice(0, 120) || 'Imported project',
        description: (p.description ?? '').slice(0, 2000),
        client: '',
        status: 'active',
        due_at: null,
        created_by: s.runner.id,
        created_at: now,
        archived_at: null,
        chat_webhook_url_enc: null,
        default_template_id: null,
        legal_hold: 0,
        last_activity_at: now,
      })
      .execute();
    await mapEntity(s, 'project', projectId, `${pre}${p.id}`);
    await ctx.db
      .insertInto('project_members')
      .values({ project_id: projectId, user_id: s.runner.id, role: 'manager', created_at: now })
      .execute();
  }
  bump(s.report, 'projects', s.opts.intoProjectId ? 0 : 1);

  // Folders, parents first.
  const folderIds = new Map<string, string>();
  const pending = [...p.folders];
  for (let guard = 0; pending.length && guard < 10_000; guard++) {
    const f = pending.shift()!;
    if (f.parentId && !folderIds.has(f.parentId) && p.folders.some((x) => x.id === f.parentId)) {
      pending.push(f);
      continue;
    }
    const id = ulid();
    await ctx.db
      .insertInto('folders')
      .values({
        id,
        project_id: projectId,
        parent_id: (f.parentId && folderIds.get(f.parentId)) || rootFolder,
        name: f.name.slice(0, 120) || 'Folder',
        position: folderIds.size,
        created_at: now,
      })
      .execute();
    folderIds.set(f.id, id);
    bump(s.report, 'folders');
    if (s.opts.intoProjectId) await mapEntity(s, 'folder', id, `${pre}${f.id}`);
  }

  for (const pr of p.proofs) {
    let proofId: string | null = null;
    let current: string | null = null;
    let number = 0;
    const versionOf = new Map<string, { id: string; number: number; sha: string }>();
    const decisions: Array<{
      d: SrcModel['projects'][0]['proofs'][0]['versions'][0]['decisions'][0];
      versionSrc: string;
    }> = [];
    let ownerId = s.runner.id;
    for (const v of [...pr.versions].sort((a, b) => a.number - b.number)) {
      s.done++;
      await progress(s, `${p.name} / ${pr.name} v${v.number}`);
      let got: { file: string; size: number; sha: string };
      try {
        got = await download(s, v.file.ref, v.file.name);
      } catch (err) {
        s.report.skipped.push({
          type: 'version',
          sourceId: v.id,
          name: `${pr.name} v${v.number}`,
          reason: (err as Error).message,
        });
        continue;
      }
      const c = classify(await readHead(got.file), v.file.name);
      if (!c.ok) {
        await rm(got.file, { force: true });
        s.report.skipped.push({
          type: 'version',
          sourceId: v.id,
          name: `${pr.name} v${v.number} (${v.file.name})`,
          reason:
            c.code === 'ai_no_pdf_compat'
              ? 'an .ai file saved without PDF compatibility'
              : 'a file type we can’t review',
        });
        continue;
      }
      const createdAt = v.createdAt ?? now;
      if (!proofId) {
        proofId = ulid();
        if (v.uploaderKey) {
          const up = await personRef(s, v.uploaderKey);
          if (up.type === 'user') ownerId = up.id;
        }
        await ctx.db
          .insertInto('proofs')
          .values({
            id: proofId,
            project_id: projectId,
            folder_id: (pr.folderId && folderIds.get(pr.folderId)) || rootFolder,
            name: pr.name.slice(0, 120) || v.file.name,
            description: '',
            kind: kindFor(c.format),
            status: 'draft',
            owner_id: ownerId,
            current_version_id: null,
            due_at: null,
            on_new_version: 'restart_stage',
            locked_at: null,
            locked_by: null,
            created_at: createdAt,
            updated_at: createdAt,
          })
          .execute();
        if (s.opts.intoProjectId) await mapEntity(s, 'proof', proofId, `${pre}${pr.id}`);
        bump(s.report, 'proofs');
      }
      number++;
      const versionId = ulid();
      const uploader = v.uploaderKey ? await personRef(s, v.uploaderKey) : null;
      await ctx.db
        .insertInto('proof_versions')
        .values({
          id: versionId,
          proof_id: proofId,
          number,
          source_key: sourceKey(proofId, number),
          sha256: got.sha,
          size: got.size,
          mime: c.mime,
          format: c.format,
          original_name: v.file.name.slice(0, 255),
          note: (v.note ?? '').slice(0, 2000),
          uploaded_by: uploader?.type === 'user' ? uploader.id : ownerId,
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
          created_at: createdAt,
        })
        .execute();
      await ctx.storage.putFile(sourceKey(proofId, number), got.file, c.mime, { move: true });
      await ctx.renders.enqueue(versionId);
      current = versionId;
      versionOf.set(v.id, { id: versionId, number, sha: got.sha });
      bump(s.report, 'versions');

      // Threads and comments, with their original authors and times.
      let tn = 0;
      for (const t of v.threads) {
        if (!t.comments.length) continue;
        const author = await personRef(
          s,
          t.authorKey ?? t.comments[0]!.authorKey,
          t.authorName ?? t.comments[0]!.authorName,
        );
        let ax: number | null = null;
        let ay: number | null = null;
        let approximate = 0;
        if (t.anchor?.units === 'normalized') {
          ax = Math.min(1, Math.max(0, t.anchor.x));
          ay = Math.min(1, Math.max(0, t.anchor.y));
        } else if (t.anchor) {
          ax = 0.5;
          ay = 0.5;
          approximate = 1;
          s.report.approximate.push({
            type: 'thread',
            sourceId: t.id,
            name: `${pr.name} v${v.number}`,
            reason: `position in the source’s own units (${t.anchor.raw ?? `${t.anchor.x}, ${t.anchor.y}`}); placed at the centre`,
          });
        }
        if (t.shape && ax === null) {
          ax = 0.5;
          ay = 0.5;
        }
        const id = ulid();
        tn++;
        await ctx.db
          .insertInto('threads')
          .values({
            id,
            root_id: id,
            proof_id: proofId,
            version_id: versionId,
            number: tn,
            page: Math.max(0, t.page),
            frame_start: t.frames?.start ?? null,
            frame_end: t.frames?.end ?? null,
            time_start_ms: t.frames ? null : (t.ms?.start ?? null),
            time_end_ms: t.frames ? null : (t.ms?.end ?? null),
            shape_json: t.shape && t.shape.type !== 'pin' ? JSON.stringify(t.shape) : null,
            anchor_x: ax,
            anchor_y: ay,
            color: 1,
            visibility: t.visibility,
            status: t.resolved ? 'resolved' : 'open',
            resolved_by: t.resolved ? s.runner.id : null,
            resolved_at: t.resolved ? (t.comments.at(-1)?.createdAt ?? t.createdAt) : null,
            carried_from_id: null,
            ghost: 0,
            position_changed: 0,
            author_type: author.type,
            author_id: author.id,
            created_at: t.createdAt,
            updated_at: t.comments.at(-1)?.createdAt ?? t.createdAt,
            approximate,
          })
          .execute();
        bump(s.report, 'threads');
        for (const [i, cm] of t.comments.entries()) {
          const by = i === 0 ? author : await personRef(s, cm.authorKey, cm.authorName);
          const footer = i === 0 && t.drawingDropped ? '\n\n(drawing not imported)' : '';
          const cid = ulid();
          await ctx.db
            .insertInto('comments')
            .values({
              id: cid,
              thread_id: id,
              author_type: by.type,
              author_id: by.id,
              body: (cm.body.trim() || '(no text)').slice(0, 10_000 - footer.length) + footer,
              edited_at: null,
              deleted_at: null,
              created_at: cm.createdAt,
            })
            .execute();
          await indexComment(ctx.db, cid);
          bump(s.report, 'comments');
        }
      }
      for (const d of v.decisions) decisions.push({ d, versionSrc: v.id });
    }
    if (!proofId) {
      // A one-version proof is already reported through its version.
      if (pr.versions.length > 1)
        s.report.skipped.push({
          type: 'proof',
          sourceId: pr.id,
          name: pr.name,
          reason: 'none of its versions could be imported',
        });
      continue;
    }
    await ctx.db
      .updateTable('proofs')
      .set({ current_version_id: current, updated_at: nowIso() })
      .where('id', '=', proofId)
      .execute();
    if (decisions.length) await importDecisions(s, proofId, decisions, versionOf);
    await indexProof(ctx.db, proofId);
  }
}

async function importDecisions(
  s: RunState,
  proofId: string,
  list: Array<{
    d: SrcModel['projects'][0]['proofs'][0]['versions'][0]['decisions'][0];
    versionSrc: string;
  }>,
  versionOf: Map<string, { id: string; number: number; sha: string }>,
) {
  const { ctx } = s;
  const stageNames = [...new Set(list.map((x) => x.d.stageName || IMPORTED_STAGE))];
  const stages: Array<{ id: string; name: string; status: StageStatus; outcome: Outcome | null }> =
    [];
  const participants = new Set<string>();
  for (const [position, name] of stageNames.entries()) {
    const id = ulid();
    const inStage = list
      .filter((x) => (x.d.stageName || IMPORTED_STAGE) === name)
      .filter((x) => versionOf.has(x.versionSrc))
      .sort((a, b) => a.d.createdAt.localeCompare(b.d.createdAt));
    // The stage's outcome comes from each person's latest decision on the latest decided version.
    const lastVersion = Math.max(0, ...inStage.map((x) => versionOf.get(x.versionSrc)!.number));
    const latest = new Map<string, Decision>();
    for (const x of inStage)
      if (versionOf.get(x.versionSrc)!.number === lastVersion)
        latest.set(x.d.personKey, x.d.decision);
    const o = outcomeOf([...latest.values()]);
    const completedAt = inStage.at(-1)?.d.createdAt ?? nowIso();
    await ctx.db
      .insertInto('proof_stages')
      .values({
        id,
        proof_id: proofId,
        position,
        name: name.slice(0, 80),
        rule: 'all',
        quorum_n: null,
        status: o.status,
        outcome: o.outcome,
        started_at: inStage[0]?.d.createdAt ?? completedAt,
        due_at: null,
        completed_at: o.status === 'complete' ? completedAt : null,
        deadline_hours: null,
        auto_start: 1,
        lock_on_approve: 0,
        reminders_json: null,
        reminders_sent_json: '[]',
      })
      .execute();
    stages.push({ id, name, ...o });
    const lastBy = new Map<string, string>();
    for (const x of inStage) {
      const v = versionOf.get(x.versionSrc)!;
      const who = await personRef(s, x.d.personKey);
      const key = `${who.type}:${who.id}`;
      if (!participants.has(key)) {
        participants.add(key);
        await ctx.db
          .insertInto('participants')
          .values({
            proof_id: proofId,
            principal_type: who.type,
            principal_id: who.id,
            role: 'reviewer',
            stage_position: position,
            visible_to_guests: 1,
            allow_download: 0,
            invited_by: s.runner.id,
            invited_at: x.d.createdAt,
            last_viewed_version_id: null,
            last_viewed_at: null,
          })
          .execute();
      }
      const open = await ctx.db
        .selectFrom('threads')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('version_id', '=', v.id)
        .where('status', '=', 'open')
        .executeTakeFirst();
      const newId = ulid();
      await ctx.db
        .insertInto('decisions')
        .values({
          id: newId,
          proof_id: proofId,
          version_id: v.id,
          version_number: v.number,
          version_sha256: v.sha,
          stage_id: id,
          stage_name: name.slice(0, 80),
          principal_type: who.type,
          principal_id: who.id,
          principal_email_snapshot: who.email,
          principal_name_snapshot: who.name,
          decision: x.d.decision,
          note: (x.d.note ?? '').slice(0, 2000),
          open_threads_count: Number(open?.n ?? 0),
          recorded_by_user_id: null,
          on_behalf_reason: null,
          ip: null,
          user_agent: null,
          created_at: x.d.createdAt,
          superseded_by: null,
          imported: 1,
        })
        .execute();
      // An earlier decision by the same person in this stage is superseded by this one.
      const prev = lastBy.get(key);
      if (prev)
        await ctx.db
          .updateTable('decisions')
          .set({ superseded_by: newId })
          .where('id', '=', prev)
          .execute();
      lastBy.set(key, newId);
      bump(s.report, 'decisions');
    }
  }
  await ctx.db
    .updateTable('proofs')
    .set({ status: deriveStatus(stages) })
    .where('id', '=', proofId)
    .execute();
}

/** Remove what a run created for one source project (a run that stopped half-way through it). */
async function cleanUnfinished(ctx: Ctx, importId: string, done: Set<string>) {
  const rows = await ctx.db
    .selectFrom('import_map')
    .selectAll()
    .where('import_id', '=', importId)
    .orderBy('seq', 'desc')
    .execute();
  const stale = rows.filter(
    (r) => r.entity_type !== 'guest' && !done.has(r.source_id.split(':')[0]!),
  );
  await removeEntities(ctx, stale, null);
  for (const r of stale)
    await ctx.db
      .deleteFrom('import_map')
      .where('import_id', '=', importId)
      .where('entity_type', '=', r.entity_type)
      .where('entity_id', '=', r.entity_id)
      .execute();
}

async function removeEntities(
  ctx: Ctx,
  rows: Array<{ entity_type: string; entity_id: string }>,
  actorId: string | null,
) {
  for (const r of rows) {
    if (r.entity_type === 'project') {
      const p = await ctx.db
        .selectFrom('projects')
        .select(['id', 'name'])
        .where('id', '=', r.entity_id)
        .executeTakeFirst();
      if (p) await deleteProject(ctx, p, { actorId, ip: null, action: 'import.undo.project' });
    } else if (r.entity_type === 'proof') {
      await deleteProofRows(ctx, [r.entity_id]);
      await deleteProofFiles(ctx, r.entity_id);
    } else if (r.entity_type === 'folder') {
      await ctx.db.deleteFrom('folders').where('id', '=', r.entity_id).execute();
    } else if (r.entity_type === 'guest') {
      // Only if nothing else refers to the guest now (they may have reviewed something since).
      const used = await Promise.all([
        ctx.db
          .selectFrom('comments')
          .select('id')
          .where('author_type', '=', 'guest')
          .where('author_id', '=', r.entity_id)
          .executeTakeFirst(),
        ctx.db
          .selectFrom('threads')
          .select('id')
          .where('author_type', '=', 'guest')
          .where('author_id', '=', r.entity_id)
          .executeTakeFirst(),
        ctx.db
          .selectFrom('participants')
          .select('proof_id')
          .where('principal_type', '=', 'guest')
          .where('principal_id', '=', r.entity_id)
          .executeTakeFirst(),
        ctx.db
          .selectFrom('decisions')
          .select('id')
          .where('principal_type', '=', 'guest')
          .where('principal_id', '=', r.entity_id)
          .executeTakeFirst(),
        ctx.db
          .selectFrom('guest_sessions')
          .select('id')
          .where('guest_id', '=', r.entity_id)
          .executeTakeFirst(),
      ]);
      if (!used.some(Boolean))
        await ctx.db.deleteFrom('guests').where('id', '=', r.entity_id).execute();
    }
  }
}

/**
 * Run (or resume) an import. The caller leases the row first (status 'running'). Projects
 * already in the checkpoint are skipped; one that was half done is removed and done again.
 */
export async function runImport(ctx: Ctx, imp: ImportsTable, source: Source) {
  const opts = json<ImportOptions>(imp.options_json, {});
  const model = await loadModel(ctx, imp.id);
  const done = new Set(json<string[]>(imp.checkpoint_json, []));
  await cleanUnfinished(ctx, imp.id, done);
  const runner = await ctx.db
    .selectFrom('users')
    .select(['id', 'display_name', 'email'])
    .where('id', '=', imp.created_by)
    .executeTakeFirstOrThrow();
  const last = await ctx.db
    .selectFrom('import_map')
    .select((eb) => eb.fn.max('seq').as('n'))
    .where('import_id', '=', imp.id)
    .executeTakeFirst();
  const selected = model.projects.filter((p) => !opts.projects || opts.projects.includes(p.id));
  const s: RunState = {
    ctx,
    imp,
    opts,
    model,
    source,
    report: imp.report_json ? json<ImportReport>(imp.report_json, emptyReport()) : emptyReport(),
    seq: Number(last?.n ?? 0),
    people: new Map(),
    personByKey: new Map(model.people.map((p) => [p.key, p])),
    runner: { type: 'user', id: runner.id, name: runner.display_name, email: runner.email },
    done: 0,
    total: selected.reduce((n, p) => n + countProject(p).versions, 0),
  };
  if (!imp.report_json) s.report.warnings.push(...model.warnings);
  for (const p of selected) {
    if (done.has(p.id)) {
      s.done += countProject(p).versions;
      continue;
    }
    await importProject(s, p);
    done.add(p.id);
    await ctx.db
      .updateTable('imports')
      .set({ checkpoint_json: JSON.stringify([...done]), report_json: JSON.stringify(s.report) })
      .where('id', '=', imp.id)
      .execute();
  }
  ctx.renders.kick();
  await ctx.db
    .updateTable('imports')
    .set({
      status: 'done',
      report_json: JSON.stringify(s.report),
      progress_json: JSON.stringify({ done: s.total, total: s.total, current: null }),
      finished_at: nowIso(),
      locked_until: null,
      // The vendor credential is no longer needed (skill proof-importers §0).
      credentials_enc: null,
      credentials_expire_at: null,
    })
    .where('id', '=', imp.id)
    .execute();
  await audit(ctx, {
    actorId: imp.created_by,
    action: 'import.completed',
    targetType: 'import',
    targetId: imp.id,
    metadata: { source: imp.source, created: s.report.created },
  });
  return s.report;
}

/** Undo: remove everything the import created, newest first. */
export async function undoImport(ctx: Ctx, importId: string, actorId: string) {
  const rows = await ctx.db
    .selectFrom('import_map')
    .selectAll()
    .where('import_id', '=', importId)
    .orderBy('seq', 'desc')
    .execute();
  // Projects and proofs first (their rows cascade), guests last (once nothing refers to them).
  await removeEntities(
    ctx,
    rows.filter((r) => r.entity_type !== 'guest'),
    actorId,
  );
  await removeEntities(
    ctx,
    rows.filter((r) => r.entity_type === 'guest'),
    actorId,
  );
  await ctx.db.deleteFrom('import_map').where('import_id', '=', importId).execute();
  await ctx.db
    .updateTable('imports')
    .set({ status: 'undone', undone_at: nowIso(), locked_until: null })
    .where('id', '=', importId)
    .execute();
  await audit(ctx, {
    actorId,
    action: 'import.undone',
    targetType: 'import',
    targetId: importId,
    metadata: { removed: rows.length },
  });
}
