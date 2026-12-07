// SPDX-License-Identifier: AGPL-3.0-only
// The review workflow as pure functions (PRD §8.9). The server loads a WorkflowState, applies
// an event with `next()`, persists the new state and carries out the effects. Status is always
// derived from stage outcomes, so a list and the proof view can never disagree.
//
// Reviews run ordered stages (PRD D-3): each with its reviewers, rule, deadline, auto-start and
// lock-on-approve. A single-stage review is the one-stage case.

export type Decision = 'approved' | 'approved_with_changes' | 'changes_required' | 'not_relevant';
export const DECISIONS: readonly Decision[] = [
  'approved',
  'approved_with_changes',
  'changes_required',
  'not_relevant',
];
export type Rule = 'all' | 'any' | 'decision_maker' | 'quorum';
export const RULES: readonly Rule[] = ['all', 'any', 'decision_maker', 'quorum'];
export type Outcome = 'approved' | 'approved_with_changes' | 'changes_required';
export type StageStatus = 'pending' | 'active' | 'complete' | 'skipped';
export type DerivedStatus =
  'draft' | 'in_review' | 'changes_required' | 'approved_with_changes' | 'approved';
export type OnNewVersion = 'restart_stage' | 'restart_all' | 'continue';

const APPROVE = new Set<Decision>(['approved', 'approved_with_changes']);
export const isApproval = (d: Decision) => APPROVE.has(d);

export interface StageReviewer {
  /** `user:<id>` or `guest:<id>`. */
  key: string;
  isDecisionMaker?: boolean;
}

export interface StageResult {
  complete: boolean;
  outcome?: Outcome;
  blocked?: 'no_eligible_reviewers';
}

/**
 * Has the stage reached an outcome? `decisions` holds the latest decision per principal on the
 * current version and this stage. "Not relevant" takes a reviewer out of the count.
 */
export function evaluateStage(
  stage: { rule: Rule; quorumN?: number | null },
  reviewers: StageReviewer[],
  decisions: Map<string, Decision>,
): StageResult {
  const relevant = reviewers.filter((r) => decisions.get(r.key) !== 'not_relevant');
  const authority =
    stage.rule === 'decision_maker' ? relevant.filter((r) => r.isDecisionMaker) : relevant;
  const ds = authority
    .map((r) => decisions.get(r.key))
    .filter((d): d is Decision => d !== undefined);
  if (ds.includes('changes_required')) return { complete: true, outcome: 'changes_required' };
  const approvals = ds.filter(isApproval);
  const outcome: Outcome = approvals.includes('approved_with_changes')
    ? 'approved_with_changes'
    : 'approved';
  switch (stage.rule) {
    case 'any':
      return approvals.length >= 1 ? { complete: true, outcome } : { complete: false };
    case 'quorum':
      return relevant.length > 0 &&
        approvals.length >= Math.min(Math.max(1, stage.quorumN ?? 1), relevant.length)
        ? { complete: true, outcome }
        : { complete: false };
    case 'decision_maker':
    case 'all':
      if (authority.length === 0) return { complete: false, blocked: 'no_eligible_reviewers' };
      return approvals.length === authority.length
        ? { complete: true, outcome }
        : { complete: false };
  }
}

export function deriveStatus(
  stages: ReadonlyArray<{ status: StageStatus; outcome?: Outcome | null }>,
): DerivedStatus {
  if (stages.length === 0 || stages.every((s) => s.status === 'pending')) return 'draft';
  if (stages.some((s) => s.status === 'complete' && s.outcome === 'changes_required'))
    return 'changes_required';
  if (stages.some((s) => s.status === 'active')) return 'in_review';
  const done = stages.filter((s) => s.status === 'complete');
  if (done.length && stages.every((s) => s.status === 'complete' || s.status === 'skipped'))
    return done.some((s) => s.outcome === 'approved_with_changes')
      ? 'approved_with_changes'
      : 'approved';
  return 'in_review';
}

// ----- State machine -----

export interface StageState {
  id: string;
  position: number;
  name: string;
  rule: Rule;
  quorumN: number | null;
  status: StageStatus;
  outcome: Outcome | null;
  startedAt: string | null;
  dueAt: string | null;
  completedAt: string | null;
  /** Hours from activation to the due date (null: the review's own due date or none). */
  deadlineHours: number | null;
  autoStart: boolean;
  lockOnApprove: boolean;
}

export interface WorkflowState {
  /** The proof's current version: only decisions on it count. */
  versionId: string | null;
  onNewVersion: OnNewVersion;
  stages: StageState[];
  /** Reviewers per stage position. */
  reviewers: Array<StageReviewer & { stagePosition: number }>;
  /** Latest (non-superseded) decision per principal, version and stage. */
  decisions: Array<{ key: string; stageId: string; versionId: string; decision: Decision }>;
  locked: boolean;
}

export type WfEvent =
  | { type: 'start'; dueAt?: string | null }
  | { type: 'decision'; key: string; decision: Decision; versionId: string; stageId: string }
  | { type: 'version_uploaded'; versionId: string }
  | { type: 'participant_removed'; key: string }
  | { type: 'skip_stage'; stageId: string }
  /** Start the next stage by hand (stages that don't start automatically). */
  | { type: 'start_stage'; stageId: string; dueAt?: string | null }
  | { type: 'deadline_passed'; stageId: string }
  | { type: 'unlock' };

export type NotifyTemplate =
  | 'review_requested'
  | 'decision_made'
  | 'changes_required'
  | 'stage_ready'
  | 'proof_approved'
  | 'overdue';

export type Effect =
  | { type: 'notify'; template: NotifyTemplate; stageId: string }
  | { type: 'lock' }
  | { type: 'unlock' }
  | { type: 'post_to_chat'; template: 'review_requested' | 'changes_required' | 'proof_approved' }
  | { type: 'stage_started'; stageId: string }
  | { type: 'stage_completed'; stageId: string; outcome: Outcome }
  | { type: 'status_changed'; from: DerivedStatus; to: DerivedStatus };

export class WorkflowError extends Error {
  constructor(
    public code:
      'no_stages' | 'not_active' | 'locked' | 'stale_version' | 'unknown_stage' | 'not_ready',
    message: string,
  ) {
    super(message);
  }
}

const addHours = (iso: string, h: number) =>
  new Date(Date.parse(iso) + h * 3_600_000).toISOString();

function clone(s: WorkflowState): WorkflowState {
  return {
    ...s,
    stages: s.stages.map((x) => ({ ...x })),
    reviewers: s.reviewers.map((r) => ({ ...r })),
    decisions: s.decisions.map((d) => ({ ...d })),
  };
}

/** Decisions that count for a stage right now: current version, that stage, latest per person. */
export function stageDecisions(state: WorkflowState, stage: StageState) {
  const m = new Map<string, Decision>();
  for (const d of state.decisions)
    if (d.stageId === stage.id && d.versionId === state.versionId) m.set(d.key, d.decision);
  return m;
}

export const stageReviewers = (state: WorkflowState, stage: StageState) =>
  state.reviewers.filter((r) => r.stagePosition === stage.position);

const ordered = (s: WorkflowState) => [...s.stages].sort((a, b) => a.position - b.position);

function activate(stage: StageState, now: string, dueAt: string | null | undefined, fx: Effect[]) {
  stage.status = 'active';
  stage.outcome = null;
  stage.startedAt = now;
  stage.completedAt = null;
  stage.dueAt =
    dueAt !== undefined ? dueAt : stage.deadlineHours ? addHours(now, stage.deadlineHours) : null;
  fx.push({ type: 'stage_started', stageId: stage.id });
  fx.push({ type: 'notify', template: 'review_requested', stageId: stage.id });
}

/** Evaluate the active stage; complete it and move on if it reached an outcome. */
function settle(state: WorkflowState, now: string, fx: Effect[]) {
  for (;;) {
    const stage = ordered(state).find((s) => s.status === 'active');
    if (!stage) return;
    const r = evaluateStage(stage, stageReviewers(state, stage), stageDecisions(state, stage));
    if (!r.complete || !r.outcome) return;
    stage.status = 'complete';
    stage.outcome = r.outcome;
    stage.completedAt = now;
    fx.push({ type: 'stage_completed', stageId: stage.id, outcome: r.outcome });
    if (r.outcome === 'changes_required') {
      fx.push({ type: 'notify', template: 'changes_required', stageId: stage.id });
      fx.push({ type: 'post_to_chat', template: 'changes_required' });
      return;
    }
    const nextStage = ordered(state).find(
      (s) => s.position > stage.position && s.status === 'pending',
    );
    if (!nextStage) {
      fx.push({ type: 'notify', template: 'proof_approved', stageId: stage.id });
      fx.push({ type: 'post_to_chat', template: 'proof_approved' });
      if (stage.lockOnApprove && !state.locked) {
        state.locked = true;
        fx.push({ type: 'lock' });
      }
      return;
    }
    fx.push({ type: 'notify', template: 'decision_made', stageId: stage.id });
    if (!nextStage.autoStart) {
      fx.push({ type: 'notify', template: 'stage_ready', stageId: nextStage.id });
      return;
    }
    activate(nextStage, now, undefined, fx);
  }
}

/** Apply one event. Throws WorkflowError for events that aren't allowed in this state. */
export function next(
  prev: WorkflowState,
  event: WfEvent,
  now: string,
): { state: WorkflowState; effects: Effect[] } {
  const state = clone(prev);
  const fx: Effect[] = [];
  const before = deriveStatus(prev.stages);
  const stages = ordered(state);

  switch (event.type) {
    case 'start': {
      if (!stages.length) throw new WorkflowError('no_stages', 'Add reviewers first');
      if (state.locked) throw new WorkflowError('locked', 'This proof is locked');
      for (const s of stages) {
        s.status = 'pending';
        s.outcome = null;
        s.startedAt = s.completedAt = s.dueAt = null;
      }
      activate(stages[0]!, now, event.dueAt, fx);
      fx.push({ type: 'post_to_chat', template: 'review_requested' });
      break;
    }
    case 'decision': {
      if (state.locked) throw new WorkflowError('locked', 'This proof is locked');
      if (event.versionId !== state.versionId)
        throw new WorkflowError('stale_version', 'A newer version is available');
      const stage = stages.find((s) => s.id === event.stageId);
      if (!stage) throw new WorkflowError('unknown_stage', 'No such stage');
      if (stage.status !== 'active')
        throw new WorkflowError('not_active', 'This review stage is not open for decisions');
      state.decisions = state.decisions.filter(
        (d) => !(d.key === event.key && d.stageId === stage.id && d.versionId === event.versionId),
      );
      state.decisions.push({
        key: event.key,
        stageId: stage.id,
        versionId: event.versionId,
        decision: event.decision,
      });
      settle(state, now, fx);
      // A decision that didn't finish the stage still tells the owner.
      if (!fx.some((e) => e.type === 'stage_completed'))
        fx.push({ type: 'notify', template: 'decision_made', stageId: stage.id });
      break;
    }
    case 'version_uploaded': {
      if (event.versionId === state.versionId) break;
      state.versionId = event.versionId;
      const started = stages.some((s) => s.status !== 'pending');
      if (!started || state.locked) break;
      if (state.onNewVersion === 'restart_all') {
        for (const s of stages) {
          s.status = 'pending';
          s.outcome = null;
          s.startedAt = s.completedAt = s.dueAt = null;
        }
        activate(stages[0]!, now, undefined, fx);
      } else if (state.onNewVersion === 'restart_stage') {
        // The stage under way, the one that asked for changes, or (after approval) the last
        // stage opens again: an approval covers the version it was given on, not this one.
        const current =
          stages.find((s) => s.status === 'active') ??
          stages.find((s) => s.status === 'complete' && s.outcome === 'changes_required') ??
          [...stages].reverse().find((s) => s.status === 'complete');
        if (current) activate(current, now, current.dueAt, fx);
      }
      // 'continue': state stays; decisions on old versions no longer count.
      settle(state, now, fx);
      break;
    }
    case 'participant_removed': {
      state.reviewers = state.reviewers.filter((r) => r.key !== event.key);
      settle(state, now, fx);
      break;
    }
    case 'skip_stage': {
      const stage = stages.find((s) => s.id === event.stageId);
      if (!stage) throw new WorkflowError('unknown_stage', 'No such stage');
      if (stage.status !== 'active' && stage.status !== 'pending')
        throw new WorkflowError('not_active', 'This stage has already finished');
      const wasActive = stage.status === 'active';
      stage.status = 'skipped';
      stage.completedAt = now;
      if (wasActive) {
        const nextStage = stages.find((s) => s.position > stage.position && s.status === 'pending');
        if (nextStage) activate(nextStage, now, undefined, fx);
      }
      settle(state, now, fx);
      break;
    }
    case 'start_stage': {
      if (state.locked) throw new WorkflowError('locked', 'This proof is locked');
      const stage = stages.find((s) => s.id === event.stageId);
      if (!stage) throw new WorkflowError('unknown_stage', 'No such stage');
      if (stage.status !== 'pending')
        throw new WorkflowError('not_active', 'This stage has already started');
      // Every earlier stage must have finished with an approval (or been skipped).
      const blocked = stages.some(
        (s) =>
          s.position < stage.position &&
          !(
            s.status === 'skipped' ||
            (s.status === 'complete' && s.outcome !== 'changes_required')
          ),
      );
      if (blocked || stages.some((s) => s.status === 'active'))
        throw new WorkflowError('not_ready', 'Finish the earlier stages first');
      activate(stage, now, event.dueAt, fx);
      settle(state, now, fx);
      break;
    }
    case 'deadline_passed': {
      const stage = stages.find((s) => s.id === event.stageId);
      if (stage?.status === 'active')
        fx.push({ type: 'notify', template: 'overdue', stageId: stage.id });
      break;
    }
    case 'unlock': {
      if (state.locked) {
        state.locked = false;
        fx.push({ type: 'unlock' });
      }
      break;
    }
  }

  const after = deriveStatus(state.stages);
  if (after !== before) fx.push({ type: 'status_changed', from: before, to: after });
  return { state, effects: fx };
}

/** Plain-language rule labels for the review sheet (PRD D-2). */
export function ruleLabel(rule: Rule, quorumN?: number | null) {
  switch (rule) {
    case 'all':
      return 'Everyone must approve';
    case 'any':
      return 'One approval is enough';
    case 'decision_maker':
      return 'Only the decision maker decides';
    case 'quorum':
      return (quorumN ?? 1) === 1 ? '1 approval needed' : `${quorumN} approvals needed`;
  }
}

// ----- Reminders (PRD D-9) -----

/** When to remind a stage's undecided reviewers, relative to the stage's due date. */
export interface ReminderPlan {
  /** Hours before the due date (e.g. [24]: a day ahead). */
  beforeHours: number[];
  /** On the due date itself. */
  atDue: boolean;
  /** Then every N hours while overdue (0: never). */
  everyHoursAfter: number;
  /** Tell the proof owner and project managers once a stage is this many hours late (0: never). */
  escalateAfterHours: number;
}

export const DEFAULT_REMINDERS: ReminderPlan = {
  beforeHours: [24],
  atDue: true,
  everyHoursAfter: 48,
  escalateAfterHours: 72,
};

/** At most this many overdue repeats, so a forgotten review doesn't email forever. */
export const MAX_OVERDUE_REMINDERS = 5;

export type ReminderKey = `before:${number}` | 'due' | `after:${number}` | 'escalate';

export interface DueReminder {
  key: ReminderKey;
  kind: 'due_soon' | 'due' | 'overdue' | 'escalate';
}

/**
 * Which reminders are due now and haven't been sent. Only the most recent reminder of each kind
 * goes out (a server that was down for a week sends one "overdue", not three). Pure: the
 * scheduler stores the returned keys as sent.
 */
export function remindersDue(
  stage: { status: StageStatus; startedAt: string | null; dueAt: string | null },
  plan: ReminderPlan,
  sent: ReadonlySet<string>,
  now: string,
): DueReminder[] {
  if (stage.status !== 'active' || !stage.dueAt) return [];
  const due = Date.parse(stage.dueAt);
  const started = stage.startedAt ? Date.parse(stage.startedAt) : -Infinity;
  const t = Date.parse(now);
  const H = 3_600_000;
  const out: DueReminder[] = [];
  if (t < due) {
    // Pre-due reminders: the closest one whose time has come, if it came after the stage began.
    const ready = plan.beforeHours
      .filter((h) => h > 0 && t >= due - h * H && due - h * H >= started)
      .sort((a, b) => a - b);
    const h = ready[0];
    if (h !== undefined && !plan.beforeHours.some((x) => x <= h && sent.has(`before:${x}`)))
      out.push({ key: `before:${h}`, kind: 'due_soon' });
    return out;
  }
  const late = t - due;
  if (plan.everyHoursAfter > 0 && late >= plan.everyHoursAfter * H) {
    const n = Math.min(MAX_OVERDUE_REMINDERS, Math.floor(late / (plan.everyHoursAfter * H)));
    if (!sent.has(`after:${n}`)) out.push({ key: `after:${n}`, kind: 'overdue' });
  } else if (plan.atDue && !sent.has('due')) out.push({ key: 'due', kind: 'due' });
  if (plan.escalateAfterHours > 0 && late >= plan.escalateAfterHours * H && !sent.has('escalate'))
    out.push({ key: 'escalate', kind: 'escalate' });
  return out;
}
