// SPDX-License-Identifier: AGPL-3.0-only
// Review, participants, decisions and My reviews (PRD D-1, D-2, D-7, D-11, S-1, Q-1), plus
// multi-stage workflows, on-behalf decisions, locks and the activity timeline (M4: D-3, D-10, D-12,
// Q-6).
import type { FastifyInstance } from 'fastify';
import {
  ActivityQuery,
  AddParticipantsInput,
  canManageReview,
  canUnlock,
  canViewActivity,
  DecideInput,
  LockInput,
  OnBehalfInput,
  SetWorkflowInput,
  StartStageInput,
  SendForReviewInput,
  seesInternal,
  UnlockInput,
  UpdateParticipantInput,
  type ActivityItem,
  type DecisionRecord,
  type MyReview,
  type Person,
  type PrincipalType,
  type ReviewState,
} from '@opensuite/proof-shared';
import type { Ctx } from '../../context.js';
import type { UsersTable } from '../../db/schema.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { route } from '../../lib/route.js';
import { HOUR, nowIso } from '../../lib/time.js';
import { waitingOn, when } from '../../jobs/workflow.js';
import { notifyPeople } from '../notifications/service.js';
import { proofAccess, type ProofAccess } from '../proofs/access.js';
import { toProofs } from '../proofs/service.js';
import { listActivity, noteActivity } from '../activity/service.js';
import {
  addParticipants,
  decide,
  decideOnBehalf,
  decisionRecords,
  lock,
  skipStage,
  startStage,
  updateWorkflow,
  personFor,
  removeParticipant,
  reviewState,
  sendForReview,
  toStage,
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
    scope: 'decisions:write',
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
    scope: 'decisions:read',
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
    method: 'PUT',
    url: '/proofs/:id/workflow',
    summary:
      'Set the review stages (each with reviewers, rule, deadline, auto-start, lock on approval, reminders). Started stages stay in place',
    tags: ['review'],
    body: SetWorkflowInput,
    handler: async ({ params, body, user, principal }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      const r = await updateWorkflow(ctx, pa, { id: user.id, name: user.display_name }, body);
      return {
        review: await reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id)),
        links: r.links,
      };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/stages/:stageId/start',
    summary: 'Start a stage that waits for its owner (earlier stages must be approved or skipped)',
    tags: ['review'],
    body: StartStageInput,
    handler: async ({ params, body, user, principal }) => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      const r = await startStage(
        ctx,
        pa,
        { id: user.id, name: user.display_name },
        params.stageId!,
        body,
      );
      return {
        review: await reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id)),
        links: r.links,
      };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/review/nudge',
    summary: 'Remind everyone in the running stage who hasn’t decided yet (once an hour per proof)',
    tags: ['review'],
    rateLimit: { max: 10, timeWindow: '1 minute' },
    handler: async ({ params, user, principal }): Promise<{ reminded: number }> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      const recent = await ctx.db
        .selectFrom('activity')
        .select('created_at')
        .where('proof_id', '=', pa.proof.id)
        .where('type', '=', 'reminder.nudged')
        .where('created_at', '>', new Date(Date.now() - HOUR).toISOString())
        .executeTakeFirst();
      if (recent)
        throw conflict(
          'Reviewers were reminded less than an hour ago. Give them a little time, or record a decision they gave you.',
        );
      const stages = await ctx.db
        .selectFrom('proof_stages')
        .select(['id', 'name', 'position', 'due_at'])
        .where('proof_id', '=', pa.proof.id)
        .where('status', '=', 'active')
        .execute();
      let reminded = 0;
      for (const st of stages) {
        const waiting = await waitingOn(ctx, {
          id: st.id,
          proof_id: pa.proof.id,
          position: st.position,
          current_version_id: pa.proof.current_version_id,
        });
        if (!waiting.length) continue;
        reminded += waiting.length;
        await notifyPeople(ctx, waiting, {
          kind: 'due_soon',
          proofId: pa.proof.id,
          threadId: null,
          actor: { type: 'user', id: user.id },
          title: `${user.display_name} is waiting for your decision on ${pa.proof.name}`,
          text: st.due_at
            ? `Your decision is needed in “${st.name}”, due ${when(st.due_at)}.`
            : `Your decision is needed in “${st.name}”.`,
          url: `/proofs/${pa.proof.id}`,
          urgent: true,
        });
      }
      if (!reminded) throw conflict('Everyone in the running stage has already decided.');
      await noteActivity(ctx, {
        projectId: pa.proof.project_id,
        proofId: pa.proof.id,
        actor: { type: 'user', id: user.id },
        type: 'reminder.nudged',
        data: { waiting: reminded },
      });
      return { reminded };
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/stages/:stageId/skip',
    summary: 'Skip a stage that is running or waiting; the next one starts if it auto-starts',
    tags: ['review'],
    handler: async ({ params, user, principal }): Promise<ReviewState> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      requireManage(pa);
      await skipStage(ctx, pa, { id: user.id, name: user.display_name }, params.stageId!);
      return reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id));
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/decisions/on-behalf',
    scope: 'decisions:write',
    summary:
      'Record a decision a reviewer gave by phone or email; the record says who recorded it and why',
    tags: ['review'],
    body: OnBehalfInput,
    rateLimit: { max: 30, timeWindow: '1 minute' },
    handler: async ({ params, body, user, principal, req, ip }): Promise<DecisionRecord> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      return decideOnBehalf(ctx, pa, { id: user.id, name: user.display_name }, body, {
        ip,
        userAgent: String(req.headers['user-agent'] ?? ''),
      });
    },
  });

  route(app, ctx, {
    method: 'POST',
    url: '/proofs/:id/lock',
    summary:
      'Lock an approved proof: no comments, versions or decisions until a manager unlocks it',
    tags: ['review'],
    body: LockInput,
    handler: async ({ params, body, user, principal, ip }): Promise<ReviewState> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      await lock(ctx, pa, user, body.reason, ip);
      return reviewState(ctx, await proofAccess(ctx, principal, pa.proof.id));
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/proofs/:id/activity',
    summary:
      'The proof’s activity timeline, newest first: uploads, comments, stages, decisions, locks, shares, labels',
    tags: ['review'],
    query: ActivityQuery,
    handler: async ({ params, query, principal }): Promise<{ items: ActivityItem[] }> => {
      const pa = await proofAccess(ctx, principal, params.id!);
      if (!canViewActivity(pa.grant)) throw notFound('Proof');
      return { items: await listActivity(ctx, pa, query) };
    },
  });

  route(app, ctx, {
    method: 'GET',
    url: '/me/reviews',
    summary: 'My reviews: proofs waiting for your decision, overdue first, then by due date',
    tags: ['review'],
    handler: async ({ user }): Promise<{ items: MyReview[] }> => listMyReviews(ctx, user),
  });
}

/** My reviews (also used by the Chat slash command's `/proof inbox`). */
export async function listMyReviews(ctx: Ctx, user: UsersTable): Promise<{ items: MyReview[] }> {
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
      'st.deadline_hours as stage_deadline_hours',
      'st.auto_start as stage_auto_start',
      'st.lock_on_approve as stage_lock',
      'st.reminders_json as stage_reminders',
      'st.reminders_sent_json as stage_sent',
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
            stage_deadline_hours: _sdh,
            stage_auto_start: _sas,
            stage_lock: _sl,
            stage_reminders: _srm,
            stage_sent: _sst,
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
    stage: toStage({
      id: r.stage_id,
      proof_id: r.id,
      position: r.stage_position,
      name: r.stage_name,
      rule: r.stage_rule,
      quorum_n: r.stage_quorum,
      status: r.stage_status,
      outcome: r.stage_outcome,
      started_at: r.stage_started,
      due_at: r.stage_due,
      completed_at: r.stage_completed,
      deadline_hours: r.stage_deadline_hours,
      auto_start: r.stage_auto_start,
      lock_on_approve: r.stage_lock,
      reminders_json: r.stage_reminders,
      reminders_sent_json: r.stage_sent,
    }),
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
}
