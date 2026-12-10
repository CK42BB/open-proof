// SPDX-License-Identifier: AGPL-3.0-only
// Reviews and decisions (PRD §6.8, skill proof-workflow-decisions). The pure state machine in
// shared/workflow.ts decides; this module loads its state, persists the result in the same
// transaction as the change, and carries out the effects (notifications, Chat posts, locks)
// after commit. Reviews run ordered stages (M4): each with its own reviewers (participants carry
// their stage position), rule, deadline, auto-start, lock-on-approve and reminders.
//
// Decisions are evidence: rows are only ever inserted, except `superseded_by`, which is set
// by supersede() below, and IP addresses past the retention period, truncated by truncateIps().
import {
  canCommentOn,
  canCreateShareLink,
  canDecideOnBehalf,
  canDownloadSource,
  canLock,
  canManageReview,
  canTriageThreads,
  canUnlock,
  decideBlocker,
  deriveStatus,
  isApproval,
  next,
  seesInternal,
  WorkflowError,
  type Decision,
  type DecisionRecord,
  type Effect,
  type Outcome,
  type Participant,
  type ParticipantRole,
  type OnNewVersion,
  type Person,
  type PrincipalType,
  type ReminderPlan,
  type ReviewStage,
  type ReviewState,
  type Rule,
  type StageState,
  type StageStatus,
  type WfEvent,
  type WorkflowState,
} from '@opensuite/proof-shared';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Ctx } from '../../context.js';
import type {
  Database,
  DecisionsTable,
  ParticipantsTable,
  ProofStagesTable,
  ProofsTable,
} from '../../db/schema.js';
import { json } from '../../db/index.js';
import { conflict, forbidden, HttpError } from '../../lib/errors.js';
import { ulid } from '../../lib/ids.js';
import type { Principal } from '../../lib/principal.js';
import { nowIso } from '../../lib/time.js';
import { refreshGuestScopes } from '../../realtime/gateway.js';
import { proofAudience, publishToProof } from '../../realtime/publish.js';
import { noteActivity } from '../activity/service.js';
import { audit } from '../admin/audit.js';
import { postToChat } from '../integrations/chat.js';
import { followersOf } from '../notifications/routes.js';
import { emailConfigured } from '../notifications/email.js';
import { notifyPeople, type PrincipalRef } from '../notifications/service.js';
import { createSignInLink, logLinkEvent, upsertGuest } from '../sharing/service.js';
import { loadGuestSession } from '../sharing/sessions.js';
import { grantFor, proofAccess, type ProofAccess } from '../proofs/access.js';
import { publishProof } from '../proofs/service.js';
import { webhookEvents } from '../integrations/events.js';

type Db = Kysely<Database> | Transaction<Database>;

const keyOf = (type: string, id: string) => `${type}:${id}`;

export const DECISION_LABEL: Record<Decision, string> = {
  approved: 'Approved',
  approved_with_changes: 'Approved with changes',
  changes_required: 'Changes required',
  not_relevant: 'Not relevant',
};

// ----- Loading and saving state -----

function toStageState(r: ProofStagesTable): StageState {
  return {
    id: r.id,
    position: r.position,
    name: r.name,
    rule: r.rule as Rule,
    quorumN: r.quorum_n,
    status: r.status as StageStatus,
    outcome: (r.outcome as Outcome | null) ?? null,
    startedAt: r.started_at,
    dueAt: r.due_at,
    completedAt: r.completed_at,
    deadlineHours: r.deadline_hours,
    autoStart: !!r.auto_start,
    lockOnApprove: !!r.lock_on_approve,
  };
}

export async function loadState(db: Db, proof: ProofsTable): Promise<WorkflowState> {
  const stages = await db
    .selectFrom('proof_stages')
    .selectAll()
    .where('proof_id', '=', proof.id)
    .orderBy('position')
    .execute();
  const parts = await db
    .selectFrom('participants')
    .selectAll()
    .where('proof_id', '=', proof.id)
    .where('role', 'in', ['reviewer', 'decision_maker'])
    .execute();
  const decisions = await db
    .selectFrom('decisions')
    .select(['principal_type', 'principal_id', 'stage_id', 'version_id', 'decision'])
    .where('proof_id', '=', proof.id)
    .where('superseded_by', 'is', null)
    .execute();
  return {
    versionId: proof.current_version_id,
    onNewVersion: proof.on_new_version as WorkflowState['onNewVersion'],
    stages: stages.map(toStageState),
    reviewers: parts.map((p) => ({
      key: keyOf(p.principal_type, p.principal_id),
      stagePosition: p.stage_position,
      isDecisionMaker: p.role === 'decision_maker',
    })),
    decisions: decisions.map((d) => ({
      key: keyOf(d.principal_type, d.principal_id),
      stageId: d.stage_id,
      versionId: d.version_id,
      decision: d.decision as Decision,
    })),
    locked: !!proof.locked_at,
  };
}

async function saveState(
  trx: Db,
  proof: ProofsTable,
  prev: WorkflowState,
  state: WorkflowState,
  actorUserId: string | null,
) {
  const before = new Map(prev.stages.map((s) => [s.id, s]));
  for (const s of state.stages) {
    const old = before.get(s.id);
    if (JSON.stringify(old) === JSON.stringify(s)) continue;
    // A new activation or due date starts the reminder schedule again.
    const fresh = !old || old.startedAt !== s.startedAt || old.dueAt !== s.dueAt;
    await trx
      .updateTable('proof_stages')
      .set({
        status: s.status,
        outcome: s.outcome,
        started_at: s.startedAt,
        due_at: s.dueAt,
        completed_at: s.completedAt,
        ...(fresh ? { reminders_sent_json: '[]' } : {}),
      })
      .where('id', '=', s.id)
      .execute();
  }
  const patch: Partial<ProofsTable> = {
    status: deriveStatus(state.stages),
    updated_at: nowIso(),
  };
  if (state.locked !== prev.locked) {
    patch.locked_at = state.locked ? nowIso() : null;
    patch.locked_by = state.locked ? actorUserId : null;
  }
  await trx.updateTable('proofs').set(patch).where('id', '=', proof.id).execute();
}

/** Apply one workflow event inside a transaction; effects run after commit. */
async function applyEvent(
  ctx: Ctx,
  proofId: string,
  event: WfEvent,
  o: {
    actor: PrincipalRef | null;
    before?: (trx: Transaction<Database>, proof: ProofsTable) => Promise<void>;
    /** Load the state as it was on this version (the upload has already made the new one current). */
    fromVersionId?: string | null;
  },
) {
  const result = await ctx.db.transaction().execute(async (trx) => {
    const proof = await trx
      .selectFrom('proofs')
      .selectAll()
      .where('id', '=', proofId)
      .executeTakeFirstOrThrow();
    if (o.before) await o.before(trx, proof);
    const prev = await loadState(trx, proof);
    if (o.fromVersionId !== undefined) prev.versionId = o.fromVersionId;
    const r = next(prev, event, nowIso());
    await saveState(trx, proof, prev, r.state, o.actor?.type === 'user' ? o.actor.id : null);
    return { ...r, proof };
  });
  return result;
}

/** Turn WorkflowError into the matching HTTP error. */
function httpFor(err: unknown): never {
  if (err instanceof WorkflowError) {
    const status = err.code === 'locked' ? 423 : 409;
    throw new HttpError(status, err.code, err.message);
  }
  throw err;
}

// ----- Effects -----

async function stageReviewerRefs(ctx: Ctx, proofId: string, stageId: string) {
  const stage = await ctx.db
    .selectFrom('proof_stages')
    .select('position')
    .where('id', '=', stageId)
    .executeTakeFirst();
  if (!stage) return [];
  const rows = await ctx.db
    .selectFrom('participants')
    .select(['principal_type', 'principal_id'])
    .where('proof_id', '=', proofId)
    .where('stage_position', '=', stage.position)
    .where('role', 'in', ['reviewer', 'decision_maker'])
    .execute();
  return rows.map((r) => ({ type: r.principal_type as PrincipalType, id: r.principal_id }));
}

async function managersOf(ctx: Ctx, projectId: string) {
  const rows = await ctx.db
    .selectFrom('project_members')
    .select('user_id')
    .where('project_id', '=', projectId)
    .where('role', '=', 'manager')
    .execute();
  return rows.map((r) => ({ type: 'user' as const, id: r.user_id }));
}

interface EffectContext {
  actor: PrincipalRef | null;
  actorName: string;
  message?: string;
  decision?: Decision;
  versionNumber?: number;
  /** Only these reviewers get review_requested (when adding people to a running review). */
  onlyNotify?: PrincipalRef[];
}

async function runEffects(ctx: Ctx, proof: ProofsTable, effects: Effect[], ec: EffectContext) {
  const url = `/proofs/${proof.id}`;
  const v = ec.versionNumber ?? (await currentVersionNumber(ctx, proof));
  for (const e of effects) {
    switch (e.type) {
      case 'notify': {
        if (e.template === 'review_requested') {
          const to = ec.onlyNotify ?? (await stageReviewerRefs(ctx, proof.id, e.stageId));
          const stage = await ctx.db
            .selectFrom('proof_stages')
            .select('due_at')
            .where('id', '=', e.stageId)
            .executeTakeFirst();
          const due = stage?.due_at
            ? ` Due ${new Date(stage.due_at).toUTCString().slice(0, 22)} UTC.`
            : '';
          await notifyPeople(ctx, to, {
            kind: 'review_requested',
            proofId: proof.id,
            threadId: null,
            actor: ec.actor,
            title: `${ec.actorName} asked you to review ${proof.name}`,
            text: `${ec.message ? `“${ec.message}” ` : ''}Version ${v} is ready for your decision.${due}`,
            url,
            urgent: true,
          });
        } else if (e.template === 'decision_made') {
          if (!ec.decision) break;
          await notifyPeople(
            ctx,
            (await followersOf(ctx, proof.id, proof.owner_id)).map((id) => ({ type: 'user', id })),
            {
              kind: 'decision',
              proofId: proof.id,
              threadId: null,
              actor: ec.actor,
              title: `${ec.actorName}: ${DECISION_LABEL[ec.decision]} on ${proof.name} v${v}`,
              text: '',
              url: `${url}?panel=review`,
              urgent: false,
            },
          );
        } else if (e.template === 'changes_required') {
          await notifyPeople(
            ctx,
            (await followersOf(ctx, proof.id, proof.owner_id)).map((id) => ({ type: 'user', id })),
            {
              kind: 'changes_required',
              proofId: proof.id,
              threadId: null,
              actor: ec.actor,
              title: `Changes required on ${proof.name} v${v}`,
              text: `${ec.actorName} asked for changes. Upload a new version when they’re done.`,
              url: `${url}?panel=review`,
              urgent: true,
            },
          );
        } else if (e.template === 'proof_approved') {
          await webhookEvents.approved(ctx, proof.id);
          const to = [
            ...(await followersOf(ctx, proof.id, proof.owner_id)).map((id) => ({
              type: 'user' as const,
              id,
            })),
            ...(await managersOf(ctx, proof.project_id)),
          ];
          await notifyPeople(ctx, to, {
            kind: 'approved',
            proofId: proof.id,
            threadId: null,
            actor: ec.actor,
            title: `${proof.name} v${v} is approved`,
            text: `The last decision came from ${ec.actorName}.`,
            url: `${url}?panel=review`,
            urgent: true,
          });
        } else if (e.template === 'stage_ready') {
          await notifyPeople(ctx, [{ type: 'user', id: proof.owner_id }], {
            kind: 'decision',
            proofId: proof.id,
            threadId: null,
            actor: ec.actor,
            title: `${proof.name} is ready for its next review stage`,
            text: '',
            url: `${url}?panel=review`,
            urgent: false,
          });
        }
        break;
      }
      case 'post_to_chat': {
        const link = `${ctx.config.publicUrl}${url}`;
        const text =
          e.template === 'review_requested'
            ? `${ec.actorName} sent **${proof.name}** v${v} for review: ${link}`
            : e.template === 'changes_required'
              ? `Changes required on **${proof.name}** v${v} (${ec.actorName}): ${link}`
              : `**${proof.name}** v${v} is approved: ${link}`;
        await postToChat(ctx, proof.project_id, text);
        break;
      }
      case 'stage_started':
      case 'stage_completed': {
        if (e.type === 'stage_completed')
          await webhookEvents.stageCompleted(ctx, proof.id, e.stageId, e.outcome);
        const st = await ctx.db
          .selectFrom('proof_stages')
          .select(['name', 'position'])
          .where('id', '=', e.stageId)
          .executeTakeFirst();
        await noteActivity(ctx, {
          projectId: proof.project_id,
          proofId: proof.id,
          actor: ec.actor,
          type: e.type === 'stage_started' ? 'stage.started' : 'stage.completed',
          data: {
            stage: st?.name ?? '',
            position: st?.position ?? 0,
            version: v,
            ...(e.type === 'stage_completed' ? { outcome: e.outcome } : {}),
          },
        });
        break;
      }
      case 'lock':
        await noteActivity(ctx, {
          projectId: proof.project_id,
          proofId: proof.id,
          actor: ec.actor,
          type: 'proof.locked',
          data: { reason: 'approved' },
        });
        await audit(ctx, {
          actorId: ec.actor?.type === 'user' ? ec.actor.id : null,
          action: 'proof.lock',
          targetType: 'proof',
          targetId: proof.id,
          metadata: { reason: 'approved' },
          ip: null,
        });
        break;
      default:
        break;
    }
  }
}

async function currentVersionNumber(ctx: Ctx, proof: ProofsTable) {
  if (!proof.current_version_id) return 0;
  const v = await ctx.db
    .selectFrom('proof_versions')
    .select('number')
    .where('id', '=', proof.current_version_id)
    .executeTakeFirst();
  return v?.number ?? 0;
}

/** Tell everyone who can see the proof that its review changed (each gets their own view). */
export async function publishReview(ctx: Ctx, proofId: string) {
  const proof = await ctx.db
    .selectFrom('proofs')
    .selectAll()
    .where('id', '=', proofId)
    .executeTakeFirst();
  if (!proof) return;
  // Each receiver gets their own view (their `me`, and guests only what guests may see).
  for (const userId of await proofAudience(ctx, proof.project_id, proof.id)) {
    const user = await ctx.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) continue;
    const pa = await proofAccess(ctx, { type: 'user', id: user.id, user }, proof.id).catch(
      () => null,
    );
    if (pa)
      ctx.hub.sendToUsers([user.id], 'review.updated', { review: await reviewState(ctx, pa) });
  }
  for (const conn of ctx.hub.guestConnsFor(proof.id)) {
    const g = await loadGuestSession(ctx, { id: conn.guestSessionId! });
    if (!g) continue;
    const pa = await proofAccess(ctx, g, proof.id).catch(() => null);
    if (pa) ctx.hub.sendTo(conn, 'review.updated', { review: await reviewState(ctx, pa) });
  }
  await publishProof(ctx, proof.id, 'proof.updated');
}

// ----- Reading -----

async function people(ctx: Ctx, refs: PrincipalRef[]) {
  const users = refs.filter((r) => r.type === 'user').map((r) => r.id);
  const guests = refs.filter((r) => r.type === 'guest').map((r) => r.id);
  const out = new Map<string, { name: string; email: string }>();
  if (users.length)
    for (const u of await ctx.db
      .selectFrom('users')
      .select(['id', 'display_name', 'email'])
      .where('id', 'in', users)
      .execute())
      out.set(keyOf('user', u.id), { name: u.display_name, email: u.email });
  if (guests.length)
    for (const g of await ctx.db
      .selectFrom('guests')
      .select(['id', 'name', 'email', 'erased_at'])
      .where('id', 'in', guests)
      .execute())
      out.set(keyOf('guest', g.id), {
        name: g.erased_at ? 'Erased reviewer' : g.name,
        email: g.erased_at ? '' : g.email,
      });
  return out;
}

export function personFor(
  pa: ProofAccess,
  ref: PrincipalRef,
  p: { name: string; email: string } | undefined,
): Person {
  const self = pa.principal.type === ref.type && pa.principal.id === ref.id;
  return {
    type: ref.type,
    id: ref.id,
    name: p?.name ?? 'Unknown',
    email: seesInternal(pa.grant) || self ? (p?.email ?? null) : null,
  };
}

const toStage = (s: ProofStagesTable): ReviewStage => ({
  id: s.id,
  position: s.position,
  name: s.name,
  rule: s.rule as Rule,
  quorumN: s.quorum_n,
  status: s.status as StageStatus,
  outcome: (s.outcome as Outcome | null) ?? null,
  startedAt: s.started_at,
  dueAt: s.due_at,
  completedAt: s.completed_at,
  deadlineHours: s.deadline_hours,
  autoStart: !!s.auto_start,
  lockOnApprove: !!s.lock_on_approve,
  reminders: json<ReminderPlan | null>(s.reminders_json, null),
});
export { toStage };

/** The review as the caller may see it. Guests see only participants visible to guests. */
export async function reviewState(ctx: Ctx, pa: ProofAccess): Promise<ReviewState> {
  const proof = await ctx.db
    .selectFrom('proofs')
    .selectAll()
    .where('id', '=', pa.proof.id)
    .executeTakeFirstOrThrow();
  const stages = await ctx.db
    .selectFrom('proof_stages')
    .selectAll()
    .where('proof_id', '=', proof.id)
    .orderBy('position')
    .execute();
  const stage =
    stages.find((s) => s.status === 'active') ??
    [...stages].reverse().find((s) => s.status !== 'pending') ??
    stages[0] ??
    null;
  let pq = ctx.db
    .selectFrom('participants')
    .selectAll()
    .where('proof_id', '=', proof.id)
    .orderBy('invited_at');
  if (!seesInternal(pa.grant))
    pq = pq.where((eb) =>
      eb.or([
        eb('visible_to_guests', '=', 1),
        eb.and([eb('principal_type', '=', 'guest'), eb('principal_id', '=', pa.principal.id)]),
      ]),
    );
  const parts = await pq.execute();
  // Each participant's latest decision on the current version, in their own stage.
  const decisions = await ctx.db
    .selectFrom('decisions')
    .selectAll()
    .where('proof_id', '=', proof.id)
    .where('version_id', '=', proof.current_version_id ?? '')
    .where('superseded_by', 'is', null)
    .execute();
  const stageAt = new Map(stages.map((s) => [s.position, s.id]));
  const byStage = new Map(
    decisions.map((d) => [`${d.stage_id}|${keyOf(d.principal_type, d.principal_id)}`, d]),
  );
  const decisionOf = (k: string, position: number) =>
    byStage.get(`${stageAt.get(position) ?? ''}|${k}`);
  const latest = new Map(
    decisions
      .filter((d) => d.stage_id === stage?.id)
      .map((d) => [keyOf(d.principal_type, d.principal_id), d]),
  );
  const names = await people(
    ctx,
    parts.map((p) => ({ type: p.principal_type as PrincipalType, id: p.principal_id })),
  );
  const participants: Participant[] = parts.map((p) => {
    const k = keyOf(p.principal_type, p.principal_id);
    const d = decisionOf(k, p.stage_position);
    return {
      person: personFor(
        pa,
        { type: p.principal_type as PrincipalType, id: p.principal_id },
        names.get(k),
      ),
      role: p.role as ParticipantRole,
      visibleToGuests: !!p.visible_to_guests,
      invitedAt: p.invited_at,
      stagePosition: p.stage_position,
      decision: (d?.decision as Decision | undefined) ?? null,
      decidedAt: d?.created_at ?? null,
    };
  });
  // Re-read the grant: the proof may have been locked since pa was built.
  const fresh = await grantFor(ctx, pa.principal, proof, pa.project);
  const myKey = keyOf(pa.principal.type, pa.principal.id);
  const mine = fresh.participant;
  const open = proof.current_version_id
    ? await ctx.db
        .selectFrom('threads')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('version_id', '=', proof.current_version_id)
        .where('status', '=', 'open')
        .where('visibility', '=', 'everyone')
        .executeTakeFirst()
    : null;
  return {
    proofId: proof.id,
    status: proof.status as ReviewState['status'],
    lockedAt: proof.locked_at,
    stage: stage ? toStage(stage) : null,
    stages: stages.map(toStage),
    onNewVersion: proof.on_new_version as OnNewVersion,
    participants,
    me: {
      participantRole: (mine?.role as ParticipantRole | undefined) ?? null,
      decision: (latest.get(myKey)?.decision as Decision | undefined) ?? null,
      blocker: proof.current_version_id
        ? decideBlocker(fresh.grant, {
            active: stage?.status === 'active',
            isStageReviewer: !!mine && !!stage && mine.stage_position === stage.position,
          })
        : 'no_active_review',
      canManage: canManageReview(fresh.grant),
      canComment: canCommentOn(fresh.grant, 'everyone'),
      canCommentInternal: canCommentOn(fresh.grant, 'internal'),
      canTriage: canTriageThreads(fresh.grant),
      canDownload: canDownloadSource(fresh.grant),
      canShare: canCreateShareLink(fresh.grant, { canDownload: false, canDecide: false }),
      canDecideOnBehalf: canDecideOnBehalf(fresh.grant),
      canLock:
        canLock(fresh.grant) &&
        (proof.status === 'approved' || proof.status === 'approved_with_changes'),
      canUnlock: !!proof.locked_at && canUnlock(fresh.grant),
    },
    openThreadCount: Number(open?.n ?? 0),
  };
}

export function toDecisionRecord(
  d: DecisionsTable,
  internal: boolean,
  recorderName?: string,
): DecisionRecord {
  return {
    id: d.id,
    proofId: d.proof_id,
    versionId: d.version_id,
    versionNumber: d.version_number,
    versionSha256: d.version_sha256,
    stageName: d.stage_name,
    principalType: d.principal_type as PrincipalType,
    principalId: d.principal_id,
    name: d.principal_name_snapshot,
    email: internal ? d.principal_email_snapshot : null,
    decision: d.decision as Decision,
    note: d.note,
    openThreadsCount: d.open_threads_count,
    ip: internal ? d.ip : null,
    userAgent: internal ? d.user_agent : null,
    createdAt: d.created_at,
    supersededBy: d.superseded_by,
    recordedBy: d.recorded_by_user_id
      ? { id: d.recorded_by_user_id, name: recorderName ?? 'A teammate' }
      : null,
    onBehalfReason: d.on_behalf_reason,
    imported: !!Number(d.imported),
  };
}

async function recorderNames(ctx: Ctx, rows: DecisionsTable[]) {
  const ids = [...new Set(rows.map((r) => r.recorded_by_user_id).filter((x): x is string => !!x))];
  if (!ids.length) return new Map<string, string>();
  const users = await ctx.db
    .selectFrom('users')
    .select(['id', 'display_name'])
    .where('id', 'in', ids)
    .execute();
  return new Map(users.map((u) => [u.id, u.display_name]));
}

/** The decision record. Internal people see all of it; guests see only their own decisions. */
export async function decisionRecords(ctx: Ctx, pa: ProofAccess): Promise<DecisionRecord[]> {
  let q = ctx.db
    .selectFrom('decisions')
    .selectAll()
    .where('proof_id', '=', pa.proof.id)
    .orderBy('id', 'desc');
  const internal = seesInternal(pa.grant);
  if (!internal)
    q = q.where('principal_type', '=', 'guest').where('principal_id', '=', pa.principal.id);
  const rows = await q.limit(1000).execute();
  const names = await recorderNames(ctx, rows);
  return rows.map((d) => toDecisionRecord(d, internal, names.get(d.recorded_by_user_id ?? '')));
}

// ----- Changing -----

/** The single review stage (M2), created on first use. */
async function ensureStage(trx: Db, proofId: string, rule: Rule, quorumN: number | null) {
  const existing = await trx
    .selectFrom('proof_stages')
    .selectAll()
    .where('proof_id', '=', proofId)
    .where('position', '=', 0)
    .executeTakeFirst();
  if (existing) {
    await trx
      .updateTable('proof_stages')
      .set({ rule, quorum_n: rule === 'quorum' ? (quorumN ?? 1) : null, name: 'Review' })
      .where('id', '=', existing.id)
      .execute();
    return existing.id;
  }
  const id = ulid();
  await trx
    .insertInto('proof_stages')
    .values({
      id,
      proof_id: proofId,
      position: 0,
      name: 'Review',
      rule,
      quorum_n: rule === 'quorum' ? (quorumN ?? 1) : null,
      status: 'pending',
      outcome: null,
      started_at: null,
      due_at: null,
      completed_at: null,
      deadline_hours: null,
      auto_start: 1,
      lock_on_approve: 0,
      reminders_json: null,
      reminders_sent_json: '[]',
    })
    .execute();
  return id;
}

export interface ReviewerSpec {
  userId?: string;
  email?: string;
  name?: string;
  role: ParticipantRole;
  allowDownload: boolean;
}

/** Add or update participants. Unknown emails become guests. Returns who was newly added. */
export async function upsertParticipants(
  ctx: Ctx,
  inviterId: string,
  proofId: string,
  specs: ReviewerSpec[],
  stagePosition = 0,
) {
  const added: PrincipalRef[] = [];
  const now = nowIso();
  for (const s of specs) {
    let ref: PrincipalRef;
    if (s.userId) {
      const u = await ctx.db
        .selectFrom('users')
        .select(['id', 'role', 'deactivated_at'])
        .where('id', '=', s.userId)
        .executeTakeFirst();
      if (!u || u.deactivated_at || u.role === 'bot')
        throw new HttpError(
          400,
          'bad_request',
          'One of the people you chose can’t review (deactivated or a bot)',
        );
      ref = { type: 'user', id: u.id };
    } else {
      const email = s.email!.toLowerCase();
      const u = await ctx.db
        .selectFrom('users')
        .select(['id', 'deactivated_at', 'role'])
        .where('email', '=', email)
        .executeTakeFirst();
      if (u && !u.deactivated_at && u.role !== 'bot') ref = { type: 'user', id: u.id };
      else ref = { type: 'guest', id: (await upsertGuest(ctx, email, s.name)).id };
    }
    const existing = await ctx.db
      .selectFrom('participants')
      .select('role')
      .where('proof_id', '=', proofId)
      .where('principal_type', '=', ref.type)
      .where('principal_id', '=', ref.id)
      .executeTakeFirst();
    if (existing) {
      await ctx.db
        .updateTable('participants')
        .set({
          role: s.role,
          allow_download: s.allowDownload ? 1 : 0,
          stage_position: stagePosition,
        })
        .where('proof_id', '=', proofId)
        .where('principal_type', '=', ref.type)
        .where('principal_id', '=', ref.id)
        .execute();
      continue;
    }
    await ctx.db
      .insertInto('participants')
      .values({
        proof_id: proofId,
        principal_type: ref.type,
        principal_id: ref.id,
        role: s.role,
        stage_position: stagePosition,
        visible_to_guests: 1,
        allow_download: s.allowDownload ? 1 : 0,
        invited_by: inviterId,
        invited_at: now,
        last_viewed_version_id: null,
        last_viewed_at: null,
      })
      .execute();
    added.push(ref);
    const proof = await ctx.db
      .selectFrom('proofs')
      .select('project_id')
      .where('id', '=', proofId)
      .executeTakeFirst();
    if (proof)
      await noteActivity(ctx, {
        projectId: proof.project_id,
        proofId,
        actor: { type: 'user', id: inviterId },
        type: 'participant.added',
        data: { principalType: ref.type, principalId: ref.id, role: s.role, stage: stagePosition },
      });
  }
  return added;
}

/** A person's key from a reviewer spec, resolved like upsertParticipants does (for dedupe). */
async function refOfSpec(ctx: Ctx, s: ReviewerSpec): Promise<string> {
  if (s.userId) return keyOf('user', s.userId);
  const email = s.email!.toLowerCase();
  const u = await ctx.db
    .selectFrom('users')
    .select(['id', 'deactivated_at', 'role'])
    .where('email', '=', email)
    .executeTakeFirst();
  if (u && !u.deactivated_at && u.role !== 'bot') return keyOf('user', u.id);
  const g = await ctx.db
    .selectFrom('guests')
    .select('id')
    .where('email', '=', email)
    .executeTakeFirst();
  return g ? keyOf('guest', g.id) : `email:${email}`;
}

export interface StageSpec {
  id?: string;
  name: string;
  rule: Rule;
  quorumN: number | null;
  deadlineHours: number | null;
  autoStart: boolean;
  lockOnApprove: boolean;
  reminders: ReminderPlan | null;
  reviewers: ReviewerSpec[];
}

const FINISHED = new Set(['complete', 'skipped', 'active']);

/**
 * Set a proof's stages and their reviewers (PRD D-3). Stages that have run (or are running) keep
 * their place at the front, in order; the running stage may change its rule, deadline and
 * reviewers; finished ones only keep their history. Pending stages are replaced freely. Each
 * person reviews in one stage. Returns the people newly asked to review in the running stage.
 */
export async function setWorkflow(
  ctx: Ctx,
  pa: ProofAccess,
  inviter: { id: string; name: string },
  input: { onNewVersion: OnNewVersion; stages: StageSpec[] },
  /** The review is about to start over (send again): every stage is editable. */
  restart = false,
): Promise<{ addedToActive: PrincipalRef[] }> {
  if (pa.proof.locked_at)
    throw new HttpError(423, 'locked', 'This proof is approved and locked. Unlock it first.');
  const existing = await ctx.db
    .selectFrom('proof_stages')
    .selectAll()
    .where('proof_id', '=', pa.proof.id)
    .orderBy('position')
    .execute();
  const FIXED = restart ? new Set<string>() : FINISHED;
  const started = existing.filter((s) => FIXED.has(s.status));
  // Started stages must come first, in their order, and can't be removed.
  for (let i = 0; i < started.length; i++) {
    if (input.stages[i]?.id !== started[i]!.id)
      throw conflict('Stages that have started stay in place. Add new stages after them.');
  }
  const known = new Map(existing.map((s) => [s.id, s]));
  for (const st of input.stages)
    if (st.id && !known.has(st.id)) throw new HttpError(400, 'bad_request', 'Unknown stage');
  // One stage per person.
  const seen = new Map<string, string>();
  for (const st of input.stages) {
    if (st.id && known.get(st.id)!.status !== 'active' && FIXED.has(known.get(st.id)!.status))
      continue;
    for (const r of st.reviewers.filter((x) => x.role !== 'viewer')) {
      const k = await refOfSpec(ctx, r);
      if (seen.has(k))
        throw new HttpError(
          400,
          'bad_request',
          'Each person reviews in one stage. Remove the duplicate.',
        );
      seen.set(k, st.name);
    }
    if (st.rule === 'decision_maker' && !st.reviewers.some((r) => r.role === 'decision_maker'))
      throw new HttpError(400, 'bad_request', `Choose who makes the decision in “${st.name}”`);
  }
  const keep = new Set(input.stages.map((s) => s.id).filter(Boolean) as string[]);
  const active = restart ? undefined : existing.find((s) => s.status === 'active');
  const activeBefore = active
    ? new Set(
        (
          await ctx.db
            .selectFrom('participants')
            .select(['principal_type', 'principal_id'])
            .where('proof_id', '=', pa.proof.id)
            .where('stage_position', '=', active.position)
            .where('role', 'in', ['reviewer', 'decision_maker'])
            .execute()
        ).map((r) => keyOf(r.principal_type, r.principal_id)),
      )
    : new Set<string>();

  // Stage rows: positions move through a temporary range to respect the unique index.
  const positions = new Map<string, number>();
  await ctx.db.transaction().execute(async (trx) => {
    for (const s of existing.filter((x) => !keep.has(x.id)))
      await trx.deleteFrom('proof_stages').where('id', '=', s.id).execute();
    for (const s of existing.filter((x) => keep.has(x.id)))
      await trx
        .updateTable('proof_stages')
        .set({ position: s.position + 1000 })
        .where('id', '=', s.id)
        .execute();
    for (let i = 0; i < input.stages.length; i++) {
      const st = input.stages[i]!;
      const row = st.id ? known.get(st.id)! : null;
      const finished = row && row.status !== 'active' && FIXED.has(row.status);
      const quorum = st.rule === 'quorum' ? (st.quorumN ?? 1) : null;
      if (row) {
        await trx
          .updateTable('proof_stages')
          .set(
            finished
              ? { position: i }
              : {
                  position: i,
                  name: st.name,
                  rule: st.rule,
                  quorum_n: quorum,
                  deadline_hours: st.deadlineHours,
                  auto_start: st.autoStart ? 1 : 0,
                  lock_on_approve: st.lockOnApprove ? 1 : 0,
                  reminders_json: st.reminders ? JSON.stringify(st.reminders) : null,
                },
          )
          .where('id', '=', row.id)
          .execute();
        positions.set(row.id, i);
      } else {
        const id = ulid();
        await trx
          .insertInto('proof_stages')
          .values({
            id,
            proof_id: pa.proof.id,
            position: i,
            name: st.name,
            rule: st.rule,
            quorum_n: quorum,
            status: 'pending',
            outcome: null,
            started_at: null,
            due_at: null,
            completed_at: null,
            deadline_hours: st.deadlineHours,
            auto_start: st.autoStart ? 1 : 0,
            lock_on_approve: st.lockOnApprove ? 1 : 0,
            reminders_json: st.reminders ? JSON.stringify(st.reminders) : null,
            reminders_sent_json: '[]',
          })
          .execute();
      }
    }
    // Reviewers of finished stages follow their stage to its new position.
    for (const s of existing.filter((x) => keep.has(x.id)))
      await trx
        .updateTable('participants')
        .set({ stage_position: positions.get(s.id)! + 1000 })
        .where('proof_id', '=', pa.proof.id)
        .where('stage_position', '=', s.position)
        .execute();
    await trx
      .updateTable('participants')
      .set((eb) => ({ stage_position: eb('stage_position', '-', 1000) }))
      .where('proof_id', '=', pa.proof.id)
      .where('stage_position', '>=', 1000)
      .execute();
    await trx
      .updateTable('proofs')
      .set({ on_new_version: input.onNewVersion, updated_at: nowIso() })
      .where('id', '=', pa.proof.id)
      .execute();
  });

  // Reviewers per stage (finished stages keep theirs).
  const wanted = new Set<string>();
  for (let i = 0; i < input.stages.length; i++) {
    const st = input.stages[i]!;
    const row = st.id ? known.get(st.id) : null;
    if (row && row.status !== 'active' && FIXED.has(row.status)) {
      for (const p of await ctx.db
        .selectFrom('participants')
        .select(['principal_type', 'principal_id'])
        .where('proof_id', '=', pa.proof.id)
        .where('stage_position', '=', i)
        .execute())
        wanted.add(keyOf(p.principal_type, p.principal_id));
      continue;
    }
    await upsertParticipants(ctx, inviter.id, pa.proof.id, st.reviewers, i);
    for (const r of st.reviewers) wanted.add(await refOfSpec(ctx, r));
  }
  // Reviewers no longer in any stage leave the review (viewers stay).
  const gone = (
    await ctx.db
      .selectFrom('participants')
      .select(['principal_type', 'principal_id'])
      .where('proof_id', '=', pa.proof.id)
      .where('role', 'in', ['reviewer', 'decision_maker'])
      .execute()
  ).filter((p) => !wanted.has(keyOf(p.principal_type, p.principal_id)));
  for (const g of gone) {
    await ctx.db
      .deleteFrom('participants')
      .where('proof_id', '=', pa.proof.id)
      .where('principal_type', '=', g.principal_type)
      .where('principal_id', '=', g.principal_id)
      .execute();
    await noteActivity(ctx, {
      projectId: pa.proof.project_id,
      proofId: pa.proof.id,
      actor: { type: 'user', id: inviter.id },
      type: 'participant.removed',
      data: { principalType: g.principal_type, principalId: g.principal_id },
    });
    if (g.principal_type === 'guest') await refreshGuestScopes(ctx, { guestId: g.principal_id });
  }

  // Who is newly asked to decide in the running stage?
  const addedToActive: PrincipalRef[] = [];
  if (active) {
    const pos = positions.get(active.id)!;
    for (const r of await ctx.db
      .selectFrom('participants')
      .select(['principal_type', 'principal_id'])
      .where('proof_id', '=', pa.proof.id)
      .where('stage_position', '=', pos)
      .where('role', 'in', ['reviewer', 'decision_maker'])
      .execute())
      if (!activeBefore.has(keyOf(r.principal_type, r.principal_id)))
        addedToActive.push({ type: r.principal_type as PrincipalType, id: r.principal_id });
  }
  return { addedToActive };
}

/** When email isn't set up, staff copy sign-in links by hand (they don't verify the email). */
async function manualLinks(ctx: Ctx, inviterId: string, proofId: string, refs: PrincipalRef[]) {
  if (emailConfigured(ctx)) return [];
  const out: Array<{ email: string; name: string; url: string }> = [];
  for (const r of refs.filter((x) => x.type === 'guest')) {
    const g = await ctx.db
      .selectFrom('guests')
      .selectAll()
      .where('id', '=', r.id)
      .executeTakeFirstOrThrow();
    const { url } = await createSignInLink(ctx, {
      guestId: g.id,
      proofId,
      delivery: 'manual',
      createdBy: inviterId,
    });
    out.push({ email: g.email, name: g.name, url });
  }
  return out;
}

export async function sendForReview(
  ctx: Ctx,
  pa: ProofAccess,
  inviter: { id: string; name: string },
  input: {
    reviewers: ReviewerSpec[];
    rule: Rule;
    quorumN: number | null;
    dueAt: string | null;
    message: string;
    stages?: StageSpec[];
    onNewVersion?: OnNewVersion;
  },
) {
  if (!pa.proof.current_version_id) throw conflict('Upload a file before sending it for review');
  if (pa.proof.locked_at)
    throw new HttpError(
      423,
      'locked',
      'This proof is approved and locked. Unlock it to review it again.',
    );
  const wasActive = await ctx.db
    .selectFrom('proof_stages')
    .select(['id', 'position'])
    .where('proof_id', '=', pa.proof.id)
    .where('status', '=', 'active')
    .executeTakeFirst();
  let added: PrincipalRef[];
  if (input.stages) {
    // Multi-stage (M4): the stages carry their reviewers.
    added = (
      await setWorkflow(
        ctx,
        pa,
        inviter,
        {
          onNewVersion: input.onNewVersion ?? (pa.proof.on_new_version as OnNewVersion),
          stages: input.stages,
        },
        !wasActive,
      )
    ).addedToActive;
  } else {
    // One stage (the M2 API): reviewers and rule for the first stage.
    added = await upsertParticipants(ctx, inviter.id, pa.proof.id, input.reviewers);
    if (input.rule === 'decision_maker') {
      const dm = await ctx.db
        .selectFrom('participants')
        .select('principal_id')
        .where('proof_id', '=', pa.proof.id)
        .where('role', '=', 'decision_maker')
        .executeTakeFirst();
      if (!dm) throw new HttpError(400, 'bad_request', 'Choose who makes the decision');
    }
    await ctx.db.transaction().execute(async (trx) => {
      await ensureStage(trx, pa.proof.id, input.rule, input.quorumN);
    });
  }
  const reviewers = await ctx.db
    .selectFrom('participants')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('proof_id', '=', pa.proof.id)
    .where('role', 'in', ['reviewer', 'decision_maker'])
    .executeTakeFirst();
  if (!Number(reviewers?.n)) throw new HttpError(400, 'bad_request', 'Add at least one reviewer');
  const actor: PrincipalRef = { type: 'user', id: inviter.id };
  let r: Awaited<ReturnType<typeof applyEvent>> | null = null;
  try {
    if (wasActive) {
      // Already under way: update the due date, and invite only the new people.
      if (input.dueAt !== undefined)
        await ctx.db
          .updateTable('proof_stages')
          .set({ due_at: input.dueAt, reminders_sent_json: '[]' })
          .where('proof_id', '=', pa.proof.id)
          .where('status', '=', 'active')
          .execute();
      // A rule change can complete the stage: re-evaluate (removing nobody).
      r = await applyEvent(ctx, pa.proof.id, { type: 'participant_removed', key: '-' }, { actor });
      r.effects.unshift({ type: 'notify', template: 'review_requested', stageId: wasActive.id });
    } else {
      r = await applyEvent(ctx, pa.proof.id, { type: 'start', dueAt: input.dueAt }, { actor });
      await noteActivity(ctx, {
        projectId: pa.proof.project_id,
        proofId: pa.proof.id,
        actor,
        type: 'review.started',
        data: { version: await currentVersionNumber(ctx, pa.proof) },
      });
    }
  } catch (err) {
    httpFor(err);
  }
  await ctx.db
    .updateTable('proofs')
    .set({ due_at: input.dueAt })
    .where('id', '=', pa.proof.id)
    .execute();
  const links = await manualLinks(
    ctx,
    inviter.id,
    pa.proof.id,
    wasActive ? added : await allGuestRefs(ctx, pa.proof.id),
  );
  await runEffects(ctx, r!.proof, r!.effects, {
    actor,
    actorName: inviter.name,
    message: input.message,
    onlyNotify: wasActive ? added : undefined,
  });
  for (const g of added.filter((a) => a.type === 'guest'))
    await refreshGuestScopes(ctx, { guestId: g.id });
  await publishReview(ctx, pa.proof.id);
  return { links };
}

/** Change the stages of a proof without starting anything (or while a review runs). */
export async function updateWorkflow(
  ctx: Ctx,
  pa: ProofAccess,
  inviter: { id: string; name: string },
  input: { onNewVersion: OnNewVersion; stages: StageSpec[] },
) {
  const { addedToActive } = await setWorkflow(ctx, pa, inviter, input);
  const actor: PrincipalRef = { type: 'user', id: inviter.id };
  const r = await applyEvent(
    ctx,
    pa.proof.id,
    { type: 'participant_removed', key: '-' },
    { actor },
  ).catch(httpFor);
  const active = r.state.stages.find((x) => x.status === 'active');
  if (active && addedToActive.length)
    r.effects.unshift({ type: 'notify', template: 'review_requested', stageId: active.id });
  const links = active ? await manualLinks(ctx, inviter.id, pa.proof.id, addedToActive) : [];
  await runEffects(ctx, r.proof, r.effects, {
    actor,
    actorName: inviter.name,
    onlyNotify: addedToActive,
  });
  for (const g of addedToActive.filter((a) => a.type === 'guest'))
    await refreshGuestScopes(ctx, { guestId: g.id });
  await publishReview(ctx, pa.proof.id);
  return { links };
}

/** Start a stage that waits for the owner (auto-start off), or skip one. */
export async function startStage(
  ctx: Ctx,
  pa: ProofAccess,
  inviter: { id: string; name: string },
  stageId: string,
  input: { dueAt: string | null; message: string },
) {
  const actor: PrincipalRef = { type: 'user', id: inviter.id };
  const r = await applyEvent(
    ctx,
    pa.proof.id,
    { type: 'start_stage', stageId, dueAt: input.dueAt ?? undefined },
    { actor },
  ).catch(httpFor);
  const st = await ctx.db
    .selectFrom('proof_stages')
    .select('position')
    .where('id', '=', stageId)
    .executeTakeFirstOrThrow();
  const guests = (await allGuestRefs(ctx, pa.proof.id, st.position)) as PrincipalRef[];
  const links = await manualLinks(ctx, inviter.id, pa.proof.id, guests);
  await runEffects(ctx, r.proof, r.effects, {
    actor,
    actorName: inviter.name,
    message: input.message,
  });
  await publishReview(ctx, pa.proof.id);
  return { links };
}

export async function skipStage(
  ctx: Ctx,
  pa: ProofAccess,
  user: { id: string; name: string },
  stageId: string,
) {
  const actor: PrincipalRef = { type: 'user', id: user.id };
  const st = await ctx.db
    .selectFrom('proof_stages')
    .select(['name', 'position'])
    .where('id', '=', stageId)
    .where('proof_id', '=', pa.proof.id)
    .executeTakeFirst();
  if (!st) throw new HttpError(404, 'not_found', 'Stage not found');
  const r = await applyEvent(ctx, pa.proof.id, { type: 'skip_stage', stageId }, { actor }).catch(
    httpFor,
  );
  await noteActivity(ctx, {
    projectId: pa.proof.project_id,
    proofId: pa.proof.id,
    actor,
    type: 'stage.skipped',
    data: { stage: st.name, position: st.position },
  });
  await runEffects(ctx, r.proof, r.effects, { actor, actorName: user.name });
  await publishReview(ctx, pa.proof.id);
}

async function allGuestRefs(
  ctx: Ctx,
  proofId: string,
  stagePosition?: number,
): Promise<PrincipalRef[]> {
  let q = ctx.db
    .selectFrom('participants')
    .select('principal_id')
    .where('proof_id', '=', proofId)
    .where('principal_type', '=', 'guest');
  if (stagePosition !== undefined) q = q.where('stage_position', '=', stagePosition);
  const rows = await q.execute();
  return rows.map((r) => ({ type: 'guest', id: r.principal_id }));
}

/** Add people to the review (notifies them at once if the review is running). */
export async function addParticipants(
  ctx: Ctx,
  pa: ProofAccess,
  inviter: { id: string; name: string },
  specs: ReviewerSpec[],
  message: string,
) {
  // New people join the running stage (or the first one before a review starts).
  const stage = await ctx.db
    .selectFrom('proof_stages')
    .select(['id', 'status', 'position'])
    .where('proof_id', '=', pa.proof.id)
    .orderBy(sql`CASE WHEN status = 'active' THEN 0 ELSE 1 END`)
    .orderBy('position')
    .executeTakeFirst();
  const added = await upsertParticipants(
    ctx,
    inviter.id,
    pa.proof.id,
    specs,
    stage?.status === 'active' ? stage.position : 0,
  );
  const links =
    stage?.status === 'active' ? await manualLinks(ctx, inviter.id, pa.proof.id, added) : [];
  if (stage?.status === 'active') {
    const reviewers = [];
    for (const a of added) {
      const p = await ctx.db
        .selectFrom('participants')
        .select('role')
        .where('proof_id', '=', pa.proof.id)
        .where('principal_type', '=', a.type)
        .where('principal_id', '=', a.id)
        .executeTakeFirst();
      if (p && p.role !== 'viewer') reviewers.push(a);
    }
    await runEffects(
      ctx,
      pa.proof,
      [{ type: 'notify', template: 'review_requested', stageId: stage.id }],
      {
        actor: { type: 'user', id: inviter.id },
        actorName: inviter.name,
        message,
        onlyNotify: reviewers,
      },
    );
  }
  for (const g of added.filter((a) => a.type === 'guest'))
    await refreshGuestScopes(ctx, { guestId: g.id });
  await publishReview(ctx, pa.proof.id);
  return { links };
}

export async function updateParticipant(
  ctx: Ctx,
  pa: ProofAccess,
  ref: PrincipalRef,
  patch: { role?: ParticipantRole; visibleToGuests?: boolean; allowDownload?: boolean },
  actorId: string,
) {
  const set: Partial<ParticipantsTable> = {};
  if (patch.role) set.role = patch.role;
  if (patch.visibleToGuests !== undefined) set.visible_to_guests = patch.visibleToGuests ? 1 : 0;
  if (patch.allowDownload !== undefined) set.allow_download = patch.allowDownload ? 1 : 0;
  if (Object.keys(set).length)
    await ctx.db
      .updateTable('participants')
      .set(set)
      .where('proof_id', '=', pa.proof.id)
      .where('principal_type', '=', ref.type)
      .where('principal_id', '=', ref.id)
      .execute();
  // A role change can settle the stage (e.g. the last undecided person becomes a viewer).
  const r = await applyEvent(
    ctx,
    pa.proof.id,
    { type: 'participant_removed', key: '-' },
    {
      actor: { type: 'user', id: actorId },
    },
  ).catch(httpFor);
  await runEffects(ctx, r.proof, r.effects, {
    actor: { type: 'user', id: actorId },
    actorName: 'A project manager',
  });
  await publishReview(ctx, pa.proof.id);
}

export async function removeParticipant(
  ctx: Ctx,
  pa: ProofAccess,
  ref: PrincipalRef,
  actorId: string,
) {
  await ctx.db
    .deleteFrom('participants')
    .where('proof_id', '=', pa.proof.id)
    .where('principal_type', '=', ref.type)
    .where('principal_id', '=', ref.id)
    .execute();
  await noteActivity(ctx, {
    projectId: pa.proof.project_id,
    proofId: pa.proof.id,
    actor: { type: 'user', id: actorId },
    type: 'participant.removed',
    data: { principalType: ref.type, principalId: ref.id },
  });
  const r = await applyEvent(
    ctx,
    pa.proof.id,
    { type: 'participant_removed', key: keyOf(ref.type, ref.id) },
    { actor: { type: 'user', id: actorId } },
  ).catch(httpFor);
  await runEffects(ctx, r.proof, r.effects, {
    actor: { type: 'user', id: actorId },
    actorName: 'A project manager',
  });
  if (ref.type === 'guest') {
    await refreshGuestScopes(ctx, { guestId: ref.id });
  }
  await publishReview(ctx, pa.proof.id);
}

/** The one place a decision row is ever updated: marking it superseded by a newer one. */
async function supersede(trx: Db, oldIds: string[], newId: string) {
  if (!oldIds.length) return;
  await trx
    .updateTable('decisions')
    .set({ superseded_by: newId })
    .where('id', 'in', oldIds)
    .execute();
}

export async function decide(
  ctx: Ctx,
  pa: ProofAccess,
  input: { versionId: string; decision: Decision; note: string; confirmOpenComments?: number },
  meta: { ip: string; userAgent: string },
): Promise<DecisionRecord> {
  const review = await reviewState(ctx, pa);
  const blocker = review.me.blocker;
  if (blocker) {
    const messages: Record<string, [number, string]> = {
      archived: [403, 'This project is archived'],
      locked: [423, 'This proof is approved and locked'],
      no_active_review: [409, 'This proof isn’t waiting for decisions right now'],
      not_reviewer: [403, 'You aren’t a reviewer of this proof'],
      not_verified: [403, 'Confirm your email address before you decide'],
      verify_again: [403, 'Confirm it’s still you: we’ll email you a 6-digit code'],
    };
    const [status, message] = messages[blocker]!;
    throw new HttpError(status, blocker, message);
  }
  const principal = pa.principal;
  return commitDecision(ctx, pa, review, input, meta, {
    ref: { type: principal.type, id: principal.id },
    who: await snapshotOf(ctx, principal),
    // A share-link visitor who may decide joins the review as a reviewer.
    joinAsReviewer: principal.type === 'guest' && !pa.participant,
    linkId: principal.type === 'guest' ? (principal.link?.id ?? null) : null,
    recordedBy: null,
  });
}

/**
 * Record a decision a reviewer gave by phone or email (PRD D-10). The record names who recorded
 * it and why; the IP and browser are the recorder's.
 */
export async function decideOnBehalf(
  ctx: Ctx,
  pa: ProofAccess,
  recorder: { id: string; name: string },
  input: {
    principalType: PrincipalType;
    principalId: string;
    versionId: string;
    decision: Decision;
    note: string;
    reason: string;
    confirmOpenComments?: number;
  },
  meta: { ip: string; userAgent: string },
): Promise<DecisionRecord> {
  if (!canDecideOnBehalf(pa.grant))
    throw forbidden('Only whoever runs this review can record decisions for others');
  const review = await reviewState(ctx, pa);
  if (review.stage?.status !== 'active')
    throw new HttpError(
      409,
      'no_active_review',
      'This proof isn’t waiting for decisions right now',
    );
  const part = await ctx.db
    .selectFrom('participants')
    .select(['role', 'stage_position'])
    .where('proof_id', '=', pa.proof.id)
    .where('principal_type', '=', input.principalType)
    .where('principal_id', '=', input.principalId)
    .executeTakeFirst();
  if (!part || part.role === 'viewer' || part.stage_position !== review.stage.position)
    throw new HttpError(400, 'bad_request', 'They aren’t a reviewer in the current stage');
  let who: { name: string; email: string };
  if (input.principalType === 'user') {
    const u = await ctx.db
      .selectFrom('users')
      .select(['display_name', 'email'])
      .where('id', '=', input.principalId)
      .executeTakeFirstOrThrow();
    who = { name: u.display_name, email: u.email };
  } else {
    const g = await ctx.db
      .selectFrom('guests')
      .select(['name', 'email', 'erased_at'])
      .where('id', '=', input.principalId)
      .executeTakeFirstOrThrow();
    if (g.erased_at) throw new HttpError(400, 'bad_request', 'This reviewer was erased');
    who = { name: g.name, email: g.email };
  }
  return commitDecision(ctx, pa, review, input, meta, {
    ref: { type: input.principalType, id: input.principalId },
    who,
    joinAsReviewer: false,
    linkId: null,
    recordedBy: { ...recorder, reason: input.reason },
  });
}

async function commitDecision(
  ctx: Ctx,
  pa: ProofAccess,
  review: ReviewState,
  input: { versionId: string; decision: Decision; note: string; confirmOpenComments?: number },
  meta: { ip: string; userAgent: string },
  t: {
    ref: PrincipalRef;
    who: { name: string; email: string };
    joinAsReviewer: boolean;
    linkId: string | null;
    recordedBy: { id: string; name: string; reason: string } | null;
  },
): Promise<DecisionRecord> {
  const proof = await ctx.db
    .selectFrom('proofs')
    .selectAll()
    .where('id', '=', pa.proof.id)
    .executeTakeFirstOrThrow();
  const version = await ctx.db
    .selectFrom('proof_versions')
    .selectAll()
    .where('id', '=', proof.current_version_id!)
    .executeTakeFirstOrThrow();
  if (input.versionId !== version.id)
    throw new HttpError(
      409,
      'stale_version',
      `A newer version is available. Review v${version.number} to decide.`,
    );
  // The open-comments guard (D-11): approving over open comments needs the count confirmed.
  if (
    isApproval(input.decision) &&
    ctx.settings.get().confirmOpenComments &&
    review.openThreadCount > 0 &&
    input.confirmOpenComments !== review.openThreadCount
  )
    throw new HttpError(
      409,
      'open_comments',
      `There ${review.openThreadCount === 1 ? 'is 1 open comment' : `are ${review.openThreadCount} open comments`} on this version.`,
      { count: review.openThreadCount },
    );
  const stage = review.stage!;
  const key = keyOf(t.ref.type, t.ref.id);
  const id = ulid();
  const actor: PrincipalRef = t.recordedBy ? { type: 'user', id: t.recordedBy.id } : t.ref;
  let r;
  try {
    r = await applyEvent(
      ctx,
      proof.id,
      { type: 'decision', key, decision: input.decision, versionId: version.id, stageId: stage.id },
      {
        actor,
        before: async (trx) => {
          if (t.joinAsReviewer)
            await trx
              .insertInto('participants')
              .values({
                proof_id: proof.id,
                principal_type: t.ref.type,
                principal_id: t.ref.id,
                role: 'reviewer',
                stage_position: stage.position,
                visible_to_guests: 1,
                allow_download: 0,
                invited_by: null,
                invited_at: nowIso(),
                last_viewed_version_id: null,
                last_viewed_at: null,
              })
              .onConflict((oc) => oc.doNothing())
              .execute();
          const older = await trx
            .selectFrom('decisions')
            .select('id')
            .where('proof_id', '=', proof.id)
            .where('version_id', '=', version.id)
            .where('stage_id', '=', stage.id)
            .where('principal_type', '=', t.ref.type)
            .where('principal_id', '=', t.ref.id)
            .where('superseded_by', 'is', null)
            .execute();
          await trx
            .insertInto('decisions')
            .values({
              id,
              proof_id: proof.id,
              version_id: version.id,
              version_number: version.number,
              version_sha256: version.sha256,
              stage_id: stage.id,
              stage_name: stage.name,
              principal_type: t.ref.type,
              principal_id: t.ref.id,
              principal_email_snapshot: t.who.email,
              principal_name_snapshot: t.who.name,
              decision: input.decision,
              note: input.note,
              open_threads_count: review.openThreadCount,
              recorded_by_user_id: t.recordedBy?.id ?? null,
              on_behalf_reason: t.recordedBy?.reason ?? null,
              ip: meta.ip || null,
              user_agent: meta.userAgent.slice(0, 300) || null,
              created_at: nowIso(),
              superseded_by: null,
              imported: 0,
            })
            .execute();
          await supersede(
            trx,
            older.map((o) => o.id),
            id,
          );
        },
      },
    );
  } catch (err) {
    httpFor(err);
  }
  const row = await ctx.db
    .selectFrom('decisions')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  if (t.linkId)
    await logLinkEvent(ctx, t.linkId, 'decide', {
      guestId: t.ref.id,
      proofId: proof.id,
      ip: meta.ip,
    });
  // PRD C-2: decisions are in the audit log too, next to sign-ins, shares and downloads.
  await audit(ctx, {
    actorId: t.recordedBy?.id ?? (t.ref.type === 'user' ? t.ref.id : null),
    action: 'decision.record',
    targetType: 'proof',
    targetId: proof.id,
    ip: meta.ip || null,
    metadata: {
      decisionId: id,
      decision: input.decision,
      version: version.number,
      sha256: version.sha256,
      stage: stage.name,
      reviewer: { type: t.ref.type, id: t.ref.id, email: t.who.email },
      ...(t.recordedBy ? { onBehalfReason: t.recordedBy.reason } : {}),
    },
  });
  await noteActivity(ctx, {
    projectId: proof.project_id,
    proofId: proof.id,
    actor,
    type: 'decision.recorded',
    data: {
      decision: input.decision,
      version: version.number,
      stage: stage.name,
      reviewer: t.who.name,
      onBehalf: !!t.recordedBy,
    },
  });
  await runEffects(ctx, r!.proof, r!.effects, {
    actor,
    actorName: t.recordedBy ? `${t.who.name} (recorded by ${t.recordedBy.name})` : t.who.name,
    decision: input.decision,
    versionNumber: version.number,
  });
  const recorder = t.recordedBy?.name;
  await publishToProof(
    ctx,
    proof,
    'decision.created',
    { decision: toDecisionRecord(row, true, recorder) },
    {
      // Guests hear only about their own decisions.
      forGuest: (conn) =>
        conn.guestId === t.ref.id && t.ref.type === 'guest'
          ? { decision: toDecisionRecord(row, false, recorder) }
          : null,
    },
  );
  await publishReview(ctx, proof.id);
  await webhookEvents.decision(ctx, row.id);
  return toDecisionRecord(row, pa.principal.type === 'user', recorder);
}

async function snapshotOf(ctx: Ctx, p: Principal) {
  if (p.type === 'user') return { name: p.user.display_name, email: p.user.email };
  if (!p.guest)
    throw new HttpError(403, 'not_verified', 'Confirm your email address before you decide');
  return { name: p.guest.name, email: p.guest.email };
}

export async function unlock(
  ctx: Ctx,
  pa: ProofAccess,
  user: { id: string },
  reason: string,
  ip: string,
) {
  await applyEvent(
    ctx,
    pa.proof.id,
    { type: 'unlock' },
    { actor: { type: 'user', id: user.id } },
  ).catch(httpFor);
  await audit(ctx, {
    actorId: user.id,
    action: 'proof.unlock',
    targetType: 'proof',
    targetId: pa.proof.id,
    metadata: { reason },
    ip,
  });
  await noteActivity(ctx, {
    projectId: pa.proof.project_id,
    proofId: pa.proof.id,
    actor: { type: 'user', id: user.id },
    type: 'proof.unlocked',
    data: { reason },
  });
  await publishReview(ctx, pa.proof.id);
}

/** Lock an approved proof by hand (PRD D-12): no comments, versions or decisions until unlocked. */
export async function lock(
  ctx: Ctx,
  pa: ProofAccess,
  user: { id: string },
  reason: string,
  ip: string,
) {
  if (!canLock(pa.grant)) throw forbidden('Only project managers can lock a proof');
  const proof = await ctx.db
    .selectFrom('proofs')
    .select(['status', 'locked_at'])
    .where('id', '=', pa.proof.id)
    .executeTakeFirstOrThrow();
  if (proof.status !== 'approved' && proof.status !== 'approved_with_changes')
    throw conflict('Only approved proofs can be locked');
  await ctx.db
    .updateTable('proofs')
    .set({ locked_at: nowIso(), locked_by: user.id })
    .where('id', '=', pa.proof.id)
    .where('locked_at', 'is', null)
    .execute();
  await audit(ctx, {
    actorId: user.id,
    action: 'proof.lock',
    targetType: 'proof',
    targetId: pa.proof.id,
    metadata: { reason },
    ip,
  });
  await noteActivity(ctx, {
    projectId: pa.proof.project_id,
    proofId: pa.proof.id,
    actor: { type: 'user', id: user.id },
    type: 'proof.locked',
    data: { reason },
  });
  await publishReview(ctx, pa.proof.id);
}

/** Truncate an IP address to its network: IPv4 /24, IPv6 /48 (PRD §7 Privacy). */
export function truncateIp(ip: string) {
  if (ip.includes(':')) {
    const v4 = /::ffff:(\d+\.\d+\.\d+)\.\d+$/i.exec(ip);
    if (v4) return `::ffff:${v4[1]}.0`;
    const parts = ip.split('::')[0]!.split(':').filter(Boolean).slice(0, 3);
    return `${parts.join(':')}::`;
  }
  const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(ip);
  return m ? `${m[1]}.0` : ip;
}

/**
 * The other permitted change to the decision record: past the retention period, IP addresses
 * keep only their network part. Nothing else in a decision row ever changes.
 */
export async function truncateIps(ctx: Ctx, olderThan: string) {
  const rows = await ctx.db
    .selectFrom('decisions')
    .select(['id', 'ip'])
    .where('created_at', '<', olderThan)
    .where('ip', 'is not', null)
    .limit(5000)
    .execute();
  let n = 0;
  for (const r of rows) {
    const t = truncateIp(r.ip!);
    if (t === r.ip) continue;
    await ctx.db.updateTable('decisions').set({ ip: t }).where('id', '=', r.id).execute();
    n++;
  }
  return n;
}

/** A new version on the proof: restart (or continue) the review per the proof's setting. */
export async function versionUploaded(
  ctx: Ctx,
  proofId: string,
  versionId: string,
  userId: string,
) {
  const v = await ctx.db
    .selectFrom('proof_versions')
    .select('number')
    .where('id', '=', versionId)
    .executeTakeFirst();
  const previous = await ctx.db
    .selectFrom('proof_versions')
    .select('id')
    .where('proof_id', '=', proofId)
    .where('number', '<', v?.number ?? 0)
    .orderBy('number', 'desc')
    .executeTakeFirst();
  const r = await applyEvent(
    ctx,
    proofId,
    { type: 'version_uploaded', versionId },
    {
      actor: { type: 'user', id: userId },
      fromVersionId: previous?.id ?? null,
    },
  ).catch((err) => {
    ctx.log.warn({ err, proofId }, 'workflow update after upload failed');
    return null;
  });
  if (!r) return;
  const user = await ctx.db
    .selectFrom('users')
    .select('display_name')
    .where('id', '=', userId)
    .executeTakeFirst();
  await runEffects(ctx, r.proof, r.effects, {
    actor: { type: 'user', id: userId },
    actorName: user?.display_name ?? 'Someone',
    message: 'There’s a new version.',
  });
  if (r.effects.length) await publishReview(ctx, proofId);
}

/** A new version finished preparing: tell the proof's followers (reviewers hear via the review). */
export async function versionReady(ctx: Ctx, versionId: string) {
  const v = await ctx.db
    .selectFrom('proof_versions')
    .innerJoin('proofs', 'proofs.id', 'proof_versions.proof_id')
    .select([
      'proof_versions.number',
      'proof_versions.uploaded_by',
      'proofs.id',
      'proofs.name',
      'proofs.owner_id',
    ])
    .where('proof_versions.id', '=', versionId)
    .executeTakeFirst();
  if (!v || v.number < 2) return;
  const followers = await followersOf(ctx, v.id, v.owner_id);
  await notifyPeople(
    ctx,
    followers.map((id) => ({ type: 'user', id })),
    {
      kind: 'new_version',
      proofId: v.id,
      threadId: null,
      actor: { type: 'user', id: v.uploaded_by },
      title: `Version ${v.number} of ${v.name} is ready`,
      text: '',
      url: `/proofs/${v.id}`,
      urgent: false,
    },
  );
}
