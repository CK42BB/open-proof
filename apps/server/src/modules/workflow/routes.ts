// SPDX-License-Identifier: AGPL-3.0-only
// Review, participants, decisions and My reviews (PRD D-1, D-2, D-7, D-11, S-1, Q-1).
import type { FastifyInstance } from 'fastify';
import {
  AddParticipantsInput,
  canManageReview,
  canUnlock,
  DecideInput,
  SendForReviewInput,
  seesInternal,
  UnlockInput,
  UpdateParticipantInput,
  type DecisionRecord,
  type MyReview,
  type Person,
  type PrincipalType,
  type ReviewState,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { route } from '../../lib/route.js';
import { nowIso } from '../../lib/time.js';
import { proofAccess, type ProofAccess } from '../proofs/access.js';
import { toProofs } from '../proofs/service.js';
import {
  addParticipants,
  decide,
  decisionRecords,
  personFor,
  removeParticipant,
  reviewState,
  sendForReview,
  unlock,
  updateParticipant,
} from './service.js';

const principalParam = (type: string | undefined, id: string | undefined) => {
  if ((type !== 'user' && type !== 'guest') || !id) throw notFound('Participant');
  return { type: type as PrincipalType, id };
};

function requireManage(pa: ProofAccess) {
  if (!canManageReview(pa.grant))
    throw forbidden('Only a project manager or the proof’s owner can change its review');
}

/**
 * Everyone the caller may see on a proof: participants (guests: only those visible to guests),
 * the authors of conversations they can see, and themselves. Emails only for internal callers.
 */
export async function peopleOn(ctx: Ctx, pa: ProofAccess): Promise<Person[]> {
  const internal = seesInternal(pa.grant);
  let parts = ctx.db
    .selectFrom('participants')
    .select(['principal_type', 'principal_id'])
    .where('proof_id', '=', pa.proof.id);
  if (!internal)
    parts = parts.where((eb) =>
      eb.or([
        eb('visible_to_guests', '=', 1),
        eb.and([eb('principal_type', '=', 'guest'), eb('principal_id', '=', pa.principal.id)]),
      ]),
    );
  let authors = ctx.db
    .selectFrom('threads')
    .innerJoin('comments', 'comments.thread_id', 'threads.root_id')
    .select(['comments.author_type as principal_type', 'comments.author_id as principal_id'])
    .where('threads.proof_id', '=', pa.proof.id);
  if (!internal) authors = authors.where('threads.visibility', '=', 'everyone');
  const refs = new Map<string, { type: PrincipalType; id: string }>();
  for (const r of [...(await parts.execute()), ...(await authors.execute())])
    refs.set(`${r.principal_type}:${r.principal_id}`, {
      type: r.principal_type as PrincipalType,
      id: r.principal_id,
    });
  refs.set(`${pa.principal.type}:${pa.principal.id}`, {
    type: pa.principal.type,
    id: pa.principal.id,
  });
  const users = [...refs.values()].filter((r) => r.type === 'user').map((r) => r.id);
  const guests = [...refs.values()].filter((r) => r.type === 'guest').map((r) => r.id);
  const names = new Map<string, { name: string; email: string }>();
  if (users.length)
    for (const u of await ctx.db
      .selectFrom('users')
      .select(['id', 'display_name', 'email'])
      .where('id', 'in', users)
      .execute())
      names.set(`user:${u.id}`, { name: u.display_name, email: u.email });
  if (guests.length)
    for (const g of await ctx.db
      .selectFrom('guests')
      .select(['id', 'name', 'email', 'erased_at'])
      .where('id', 'in', guests)
      .execute())
      names.set(`guest:${g.id}`, {
        name: g.erased_at ? 'Erased reviewer' : g.name,
        email: g.erased_at ? '' : g.email,
      });
  return [...refs.values()]
    .filter((r) => names.has(`${r.type}:${r.id}`))
    .map((r) => personFor(pa, r, names.get(`${r.type}:${r.id}`)));
}

export function workflowRoutes(app: FastifyInstance, ctx: Ctx) {
  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/review',
    summary: 'The review: stage, participants and their decisions, and what you can do',
    tags: ['review'],
    guests: true,
    handler: async ({ params, principal }): Promise<ReviewState> =>
      reviewState(ctx, await proofAccess(ctx, principal, params.id!)),
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/people',
    summary: 'People you can see on a proof (participants and comment authors)',
    tags: ['review'],
    guests: true,
    handler: async ({ params, principal }): Promise<{ items: Person[] }> => ({
      items: await peopleOn(ctx, await proofAccess(ctx, principal, params.id!)),
    }),
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/review',
    summary:
      'Send for review: add reviewers (unknown emails become guests), set the rule and due date, and start',
    tags: ['review'],
    body: SendForReviewInput,
    rateLimit: { max: 60, timeWindow: '1 hour' },
    handler: async ({ params, body, user, principal }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      const r = await sendForReview(ctx, pa, { id: user.id, name: user.display_name }, body);
      return {
        review: await reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id)),
        links: r.links,
      };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/participants',
    summary: 'Add reviewers or viewers to a proof',
    tags: ['review'],
    body: AddParticipantsInput,
    rateLimit: { max: 60, timeWindow: '1 hour' },
    handler: async ({ params, body, user, principal }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      const r = await addParticipants(
        ctx,
        pa,
        { id: user.id, name: user.display_name },
        body.reviewers,
        body.message,
      );
      return {
        review: await reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id)),
        links: r.links,
      };
    },
  });

  route(app, ctx, {
    method: 'PATCH',
    url: '/proofs/:id/participants/:type/:pid',
    summary: 'Change a participant’s role, guest visibility or download permission',
    tags: ['review'],
    body: UpdateParticipantInput,
    handler: async ({ params, body, user, principal }): Promise<ReviewState> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      const ref = principalParam(params.type, params.pid);
      await updateParticipant(ctx, pa, ref, body, user.id);
      return reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id));
    },
  });

  route(app, ctx, {
    method: 'DELETE',
    url: '/proofs/:id/participants/:type/:pid',
    summary: 'Remove someone from a proof’s review (guests lose access at once)',
    tags: ['review'],
    handler: async ({ params, user, principal }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      await removeParticipant(ctx, pa, principalParam(params.type, params.pid), user.id);
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/decisions',
    summary:
      'Record your decision on the current version. Approving with open comments needs confirmOpenComments (409 open_comments otherwise)',
    tags: ['review'],
    guests: true,
    body: DecideInput,
    rateLimit: { max: 30, timeWindow: '1 minute' },
    handler: async ({ params, body, principal, req, ip }): Promise<DecisionRecord> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      return decide(ctx, pa, body, { ip, userAgent: String(req.headers['user-agent'] ?? '') });
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/decisions',
    summary:
      'The decision record (append-only): version hash, who, when, open comments; guests see their own',
    tags: ['review'],
    guests: true,
    handler: async ({ params, principal }): Promise<{ items: DecisionRecord[] }> => ({
      items: await decisionRecords(ctx, await proofAccess(ctx, principal, params.id!)),
    }),
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/unlock',
    summary: 'Unlock an approved, locked proof (project managers; the reason is audit-logged)',
    tags: ['review'],
    body: UnlockInput,
    handler: async ({ params, body, user, principal, ip }): Promise<ReviewState> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      if (!canUnlock(pa.grant)) throw forbidden('Only project managers can unlock a proof');
      await unlock(ctx, pa, user, body.reason, ip);
      return reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id));
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/me/reviews',
    summary: 'My reviews: proofs waiting for your decision, overdue first, then by due date',
    tags: ['review'],
    handler: async ({ user }): Promise<{ items: MyReview[] }> => {
      const rows = await ctx.db
        .selectFrom('participants as pt')
        .innerJoin('proofs', 'proofs.id', 'pt.proof_id')
        .innerJoin('projects', 'projects.id', 'proofs.project_id')
        .innerJoin('proof_stages as st', (j) =>
          j.onRef('st.proof_id', '=', 'proofs.id').onRef('st.position', '=', 'pt.stage_position'),
        )
        .selectAll('proofs')
        .select([
          'projects.name as project_name',
          'pt.role as my_role',
          'st.id as stage_id',
          'st.position as stage_position',
          'st.name as stage_name',
          'st.rule as stage_rule',
          'st.quorum_n as stage_quorum',
          'st.status as stage_status',
          'st.outcome as stage_outcome',
          'st.started_at as stage_started',
          'st.due_at as stage_due',
          'st.completed_at as stage_completed',
        ])
        .where('pt.principal_type', '=', 'user')
        .where('pt.principal_id', '=', user.id)
        .where('pt.role', 'in', ['reviewer', 'decision_maker'])
        .where('st.status', '=', 'active')
        .where('projects.status', '=', 'active')
        .where('proofs.locked_at', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('decisions as d')
                .select('d.id')
                .whereRef('d.proof_id', '=', 'proofs.id')
                .whereRef('d.version_id', '=', 'proofs.current_version_id')
                .whereRef('d.stage_id', '=', 'st.id')
                .where('d.principal_type', '=', 'user')
                .where('d.principal_id', '=', user.id)
                .where('d.superseded_by', 'is', null),
            ),
          ),
        )
        .limit(500)
        .execute();
      const proofs = new Map(
        (
          await toProofs(
            ctx,
            rows.map(
              ({
                project_name: _p,
                my_role: _r,
                stage_id: _s,
                stage_position: _sp,
                stage_name: _sn,
                stage_rule: _sr,
                stage_quorum: _sq,
                stage_status: _ss,
                stage_outcome: _so,
                stage_started: _st,
                stage_due: _sd,
                stage_completed: _sc,
                ...p
              }) => p,
            ),
          )
        ).map((p) => [p.id, p]),
      );
      const now = nowIso();
      const items: MyReview[] = rows.map((r) => ({
        proof: proofs.get(r.id)!,
        projectName: r.project_name,
        role: r.my_role as MyReview['role'],
        overdue: !!r.stage_due && r.stage_due < now,
        stage: {
          id: r.stage_id,
          position: r.stage_position,
          name: r.stage_name,
          rule: r.stage_rule as MyReview['stage']['rule'],
          quorumN: r.stage_quorum,
          status: r.stage_status as MyReview['stage']['status'],
          outcome: r.stage_outcome as MyReview['stage']['outcome'],
          startedAt: r.stage_started,
          dueAt: r.stage_due,
          completedAt: r.stage_completed,
        },
      }));
      // Overdue first, then by due date (no date last), then oldest request first.
      items.sort((a, b) => {
        if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
        const da = a.stage.dueAt ?? '9999';
        const db = b.stage.dueAt ?? '9999';
        if (da !== db) return da < db ? -1 : 1;
        return (a.stage.startedAt ?? '') < (b.stage.startedAt ?? '') ? -1 : 1;
      });
      return { items };
    },
  });
}
