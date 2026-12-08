// SPDX-License-Identifier: AGPL-3.0-only
// Webhook payloads per event (PRD I-4), documented in docs/api/webhooks.md. Each helper loads
// what it needs by id, so callers only say what happened. Payloads carry names and ids, never
// guests' email addresses.
import type { Ctx } from '../../context.js';
import { emitWebhook, proofRef } from './webhooks.js';

async function versionRef(ctx: Ctx, versionId: string) {
  const v = await ctx.db
    .selectFrom('proof_versions')
    .select([
      'id',
      'proof_id',
      'number',
      'sha256',
      'original_name',
      'size',
      'mime',
      'render_status',
      'render_error_code',
    ])
    .where('id', '=', versionId)
    .executeTakeFirst();
  if (!v) return null;
  return {
    proofId: v.proof_id,
    version: {
      id: v.id,
      number: v.number,
      sha256: v.sha256,
      fileName: v.original_name,
      size: v.size,
      mime: v.mime,
      renderStatus: v.render_status,
      ...(v.render_error_code ? { renderError: v.render_error_code } : {}),
    },
  };
}

async function personName(ctx: Ctx, type: string, id: string) {
  if (type === 'user') {
    const u = await ctx.db
      .selectFrom('users')
      .select('display_name')
      .where('id', '=', id)
      .executeTakeFirst();
    return u?.display_name ?? '';
  }
  const g = await ctx.db
    .selectFrom('guests')
    .select(['name', 'erased_at'])
    .where('id', '=', id)
    .executeTakeFirst();
  return g && !g.erased_at ? g.name : '';
}

/** Run an emitter without ever failing the caller. */
function safely(ctx: Ctx, what: string, fn: () => Promise<void>) {
  return fn().catch((err) => ctx.log.warn({ err, what }, 'webhook payload not built'));
}

export const webhookEvents = {
  versionEvent(
    ctx: Ctx,
    type: 'proof.created' | 'version.created' | 'render.ready' | 'render.failed',
    versionId: string,
  ) {
    return safely(ctx, type, async () => {
      const v = await versionRef(ctx, versionId);
      const proof = v && (await proofRef(ctx, v.proofId));
      if (!v || !proof) return;
      await emitWebhook(ctx, type, proof.projectId, { proof, version: v.version });
    });
  },

  comment(ctx: Ctx, commentId: string) {
    return safely(ctx, 'comment.created', async () => {
      const c = await ctx.db
        .selectFrom('comments as c')
        .innerJoin('threads as t', 't.id', 'c.thread_id')
        .select([
          'c.id',
          'c.body',
          'c.author_type',
          'c.author_id',
          'c.created_at',
          't.root_id',
          't.number',
          't.proof_id',
          't.version_id',
          't.visibility',
          't.page',
          't.frame_start',
          't.frame_end',
          't.time_start_ms',
          't.time_end_ms',
        ])
        .where('c.id', '=', commentId)
        .executeTakeFirst();
      const proof = c && (await proofRef(ctx, c.proof_id));
      if (!c || !proof) return;
      await emitWebhook(ctx, 'comment.created', proof.projectId, {
        proof,
        versionId: c.version_id,
        thread: {
          id: c.root_id,
          number: c.number,
          visibility: c.visibility,
          page: c.page,
          frames: c.frame_start !== null ? { start: c.frame_start, end: c.frame_end } : null,
          ms: c.time_start_ms !== null ? { start: c.time_start_ms, end: c.time_end_ms } : null,
        },
        comment: {
          id: c.id,
          body: c.body,
          createdAt: c.created_at,
          author: {
            type: c.author_type,
            id: c.author_id,
            name: await personName(ctx, c.author_type, c.author_id),
          },
        },
      });
    });
  },

  threadResolved(ctx: Ctx, rootId: string, byUserId: string) {
    return safely(ctx, 'thread.resolved', async () => {
      const t = await ctx.db
        .selectFrom('threads')
        .select(['root_id', 'number', 'proof_id', 'visibility'])
        .where('id', '=', rootId)
        .executeTakeFirst();
      const proof = t && (await proofRef(ctx, t.proof_id));
      if (!t || !proof) return;
      await emitWebhook(ctx, 'thread.resolved', proof.projectId, {
        proof,
        thread: { id: t.root_id, number: t.number, visibility: t.visibility },
        by: { type: 'user', id: byUserId, name: await personName(ctx, 'user', byUserId) },
      });
    });
  },

  decision(ctx: Ctx, decisionId: string) {
    return safely(ctx, 'decision.created', async () => {
      const d = await ctx.db
        .selectFrom('decisions')
        .selectAll()
        .where('id', '=', decisionId)
        .executeTakeFirst();
      const proof = d && (await proofRef(ctx, d.proof_id));
      if (!d || !proof) return;
      await emitWebhook(ctx, 'decision.created', proof.projectId, {
        proof,
        decision: {
          id: d.id,
          decision: d.decision,
          note: d.note,
          versionId: d.version_id,
          versionNumber: d.version_number,
          versionSha256: d.version_sha256,
          stage: { id: d.stage_id, name: d.stage_name },
          by: { type: d.principal_type, id: d.principal_id, name: d.principal_name_snapshot },
          recordedByUserId: d.recorded_by_user_id,
          openThreads: d.open_threads_count,
          createdAt: d.created_at,
        },
      });
    });
  },

  stageCompleted(ctx: Ctx, proofId: string, stageId: string, outcome: string) {
    return safely(ctx, 'stage.completed', async () => {
      const st = await ctx.db
        .selectFrom('proof_stages')
        .select(['id', 'name', 'position'])
        .where('id', '=', stageId)
        .executeTakeFirst();
      const proof = await proofRef(ctx, proofId);
      if (!st || !proof) return;
      await emitWebhook(ctx, 'stage.completed', proof.projectId, {
        proof,
        stage: { id: st.id, name: st.name, position: st.position, outcome },
      });
    });
  },

  approved(ctx: Ctx, proofId: string) {
    return safely(ctx, 'proof.approved', async () => {
      const proof = await proofRef(ctx, proofId);
      const p = await ctx.db
        .selectFrom('proofs')
        .select('current_version_id')
        .where('id', '=', proofId)
        .executeTakeFirst();
      if (!proof || !p?.current_version_id) return;
      const v = await versionRef(ctx, p.current_version_id);
      await emitWebhook(ctx, 'proof.approved', proof.projectId, {
        proof,
        version: v?.version ?? null,
      });
    });
  },
};
