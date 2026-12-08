// SPDX-License-Identifier: AGPL-3.0-only
// Full-text search (PRD Q-3, §8.10) over proof names and descriptions, comments and the text of
// PDF pages. `search_docs` is the one indexed table: SQLite keeps an FTS5 index in step with
// triggers, PostgreSQL uses a GIN index on to_tsvector('simple', …) (no stemming, so every
// language works the same). Results are filtered in SQL by what the caller can see: projects
// they belong to (all of them for org admins) and proofs they review. Guests don't search.
import { isAdmin, type SearchHit } from '@opensuite/proof-shared';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Ctx } from '../../context.js';
import type { Database, UsersTable } from '../../db/schema.js';
import { nowIso } from '../../lib/time.js';
import { actorOf } from '../projects/service.js';

type Db = Kysely<Database> | Transaction<Database>;

const MAX_BODY = 100_000;
// Snippet markers: control characters that never appear in indexed text (stripped on the way in).
const OPEN = '\u0001';
const CLOSE = '\u0002';
const clean = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').slice(0, MAX_BODY);

async function upsertDoc(
  db: Db,
  d: {
    id: string;
    kind: 'proof' | 'comment' | 'page';
    projectId: string;
    proofId: string;
    threadId?: string | null;
    versionId?: string | null;
    page?: number | null;
    visibility?: string;
    title?: string;
    body: string;
  },
) {
  const row = {
    kind: d.kind,
    project_id: d.projectId,
    proof_id: d.proofId,
    thread_id: d.threadId ?? null,
    version_id: d.versionId ?? null,
    page: d.page ?? null,
    visibility: d.visibility ?? 'everyone',
    title: clean(d.title ?? ''),
    body: clean(d.body),
    updated_at: nowIso(),
  };
  await db
    .insertInto('search_docs')
    .values({ id: d.id, ...row })
    .onConflict((oc) => oc.column('id').doUpdateSet(row))
    .execute();
}

/** A proof's name and description (on create, rename and edit). */
export async function indexProof(db: Db, proofId: string) {
  const p = await db
    .selectFrom('proofs')
    .select(['id', 'project_id', 'name', 'description'])
    .where('id', '=', proofId)
    .executeTakeFirst();
  if (!p) return;
  await upsertDoc(db, {
    id: `p:${p.id}`,
    kind: 'proof',
    projectId: p.project_id,
    proofId: p.id,
    title: p.name,
    body: p.description,
  });
}

/** A comment (created or edited). Deleted comments leave the index. */
export async function indexComment(db: Db, commentId: string) {
  const c = await db
    .selectFrom('comments')
    .innerJoin('threads', 'threads.id', 'comments.thread_id')
    .innerJoin('proofs', 'proofs.id', 'threads.proof_id')
    .select([
      'comments.id',
      'comments.body',
      'comments.deleted_at',
      'threads.id as thread_id',
      'threads.version_id',
      'threads.visibility',
      'proofs.id as proof_id',
      'proofs.project_id',
    ])
    .where('comments.id', '=', commentId)
    .executeTakeFirst();
  if (!c || c.deleted_at) {
    await db.deleteFrom('search_docs').where('id', '=', `c:${commentId}`).execute();
    return;
  }
  await upsertDoc(db, {
    id: `c:${c.id}`,
    kind: 'comment',
    projectId: c.project_id,
    proofId: c.proof_id,
    threadId: c.thread_id,
    versionId: c.version_id,
    visibility: c.visibility,
    body: c.body,
  });
}

/** A conversation changed visibility: its comments follow. */
export async function reindexThreadVisibility(db: Db, threadId: string, visibility: string) {
  await db
    .updateTable('search_docs')
    .set({ visibility })
    .where('thread_id', '=', threadId)
    .execute();
}

/**
 * Index PDF text for current versions that haven't been indexed, and drop text of versions that
 * are no longer current (search finds the proof as it is now). A background job.
 */
export async function indexPdfText(ctx: Ctx, batch = 5) {
  await ctx.db
    .deleteFrom('search_docs')
    .where('kind', '=', 'page')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('proofs')
            .select('proofs.id')
            .whereRef('proofs.current_version_id', '=', 'search_docs.version_id'),
        ),
      ),
    )
    .execute();
  const versions = await ctx.db
    .selectFrom('proof_versions as v')
    .innerJoin('proofs as p', 'p.current_version_id', 'v.id')
    .select(['v.id', 'v.proof_id', 'p.project_id'])
    .where('v.text_indexed', '=', 0)
    .where('v.render_status', '=', 'ready')
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('renditions as r')
          .select('r.id')
          .whereRef('r.version_id', '=', 'v.id')
          .where('r.kind', '=', 'text_layer'),
      ),
    )
    .limit(batch)
    .execute();
  for (const v of versions) {
    const layers = await ctx.db
      .selectFrom('renditions')
      .select(['page', 'storage_key'])
      .where('version_id', '=', v.id)
      .where('kind', '=', 'text_layer')
      .orderBy('page')
      .execute();
    for (const l of layers) {
      try {
        const chunks: Buffer[] = [];
        for await (const ch of await ctx.storage.get(l.storage_key)) chunks.push(ch as Buffer);
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          items?: Array<{ str?: unknown }>;
        };
        const text = (data.items ?? [])
          .map((i) => (typeof i.str === 'string' ? i.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!text) continue;
        await upsertDoc(ctx.db, {
          id: `t:${v.id}:${l.page}`,
          kind: 'page',
          projectId: v.project_id,
          proofId: v.proof_id,
          versionId: v.id,
          page: l.page,
          body: text,
        });
      } catch (err) {
        ctx.log.warn({ err, versionId: v.id, page: l.page }, 'PDF text not indexed');
      }
    }
    await ctx.db
      .updateTable('proof_versions')
      .set({ text_indexed: 1 })
      .where('id', '=', v.id)
      .execute();
  }
  return versions.length;
}

/** Words from the query: letters and digits only, so nothing reaches the FTS parser raw. */
export function terms(q: string) {
  return (q.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [])
    .slice(0, 12)
    .map((t) => t.toLowerCase());
}

/** Turn a snippet with markers into text plus [start, end) ranges. */
export function marksOf(s: string): { snippet: string; marks: Array<[number, number]> } {
  let out = '';
  const marks: Array<[number, number]> = [];
  let start = -1;
  for (const ch of s) {
    if (ch === OPEN) start = out.length;
    else if (ch === CLOSE) {
      if (start >= 0) marks.push([start, out.length]);
      start = -1;
    } else out += ch;
  }
  return { snippet: out, marks };
}

interface Row {
  id: string;
  kind: string;
  project_id: string;
  proof_id: string;
  thread_id: string | null;
  page: number | null;
  snip: string;
  proof_name: string;
  project_name: string;
  thread_number: number | null;
  version_number: number | null;
}

export async function search(
  ctx: Ctx,
  user: UsersTable,
  q: { q: string; projectId?: string; limit: number },
): Promise<SearchHit[]> {
  const words = terms(q.q);
  if (!words.length) return [];
  const admin = isAdmin(actorOf(user));
  // What the caller may see: their projects (all for admins), or proofs they review.
  const scope = admin
    ? sql`1 = 1`
    : sql`(d.project_id IN (SELECT project_id FROM project_members WHERE user_id = ${user.id})
          OR d.proof_id IN (SELECT proof_id FROM participants
                            WHERE principal_type = 'user' AND principal_id = ${user.id}))`;
  const project = q.projectId ? sql`AND d.project_id = ${q.projectId}` : sql``;
  const names = sql`p.name AS proof_name, pr.name AS project_name,
      (SELECT t.number FROM threads t WHERE t.id = d.thread_id) AS thread_number,
      (SELECT v.number FROM proof_versions v WHERE v.id = d.version_id) AS version_number`;
  let rows: Row[];
  if (ctx.dialect === 'sqlite') {
    // Each word must appear; the last one may be a prefix (search as you type).
    const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
    const r = await sql<Row>`
      SELECT d.id, d.kind, d.project_id, d.proof_id, d.thread_id, d.page,
        snippet(search_fts, -1, ${OPEN}, ${CLOSE}, '…', 16) AS snip, ${names}
      FROM search_fts
      JOIN search_docs d ON d.rowid = search_fts.rowid
      JOIN proofs p ON p.id = d.proof_id
      JOIN projects pr ON pr.id = d.project_id
      WHERE search_fts MATCH ${match} AND ${scope} ${project}
      ORDER BY bm25(search_fts, 4.0, 1.0)
      LIMIT ${q.limit}`.execute(ctx.db);
    rows = r.rows;
  } else {
    const tsq = words.map((w, i) => (i === words.length - 1 ? `${w}:*` : w)).join(' & ');
    const r = await sql<Row>`
      SELECT d.id, d.kind, d.project_id, d.proof_id, d.thread_id, d.page,
        ts_headline('simple', d.title || ' ' || d.body, to_tsquery('simple', ${tsq}),
          ${`StartSel=${OPEN}, StopSel=${CLOSE}, MaxWords=24, MinWords=8, ShortWord=1`}) AS snip,
        ${names}
      FROM search_docs d
      JOIN proofs p ON p.id = d.proof_id
      JOIN projects pr ON pr.id = d.project_id
      WHERE to_tsvector('simple', d.title || ' ' || d.body) @@ to_tsquery('simple', ${tsq})
        AND ${scope} ${project}
      ORDER BY ts_rank(to_tsvector('simple', d.title || ' ' || d.body),
        to_tsquery('simple', ${tsq})) DESC, d.updated_at DESC
      LIMIT ${q.limit}`.execute(ctx.db);
    rows = r.rows;
  }
  return rows.map((r) => {
    const { snippet, marks } = marksOf(r.snip ?? '');
    return {
      kind: r.kind as SearchHit['kind'],
      projectId: r.project_id,
      projectName: r.project_name,
      proofId: r.proof_id,
      proofName: r.proof_name,
      threadId: r.thread_id,
      threadNumber: r.thread_number === null ? null : Number(r.thread_number),
      page: r.page === null ? null : Number(r.page),
      versionNumber: r.version_number === null ? null : Number(r.version_number),
      snippet,
      marks,
    };
  });
}
