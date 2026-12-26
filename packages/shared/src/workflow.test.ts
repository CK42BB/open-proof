// SPDX-License-Identifier: AGPL-3.0-only
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  deriveStatus,
  evaluateStage,
  isApproval,
  DEFAULT_REMINDERS,
  next,
  remindersDue,
  ruleLabel,
  WorkflowError,
  type Decision,
  type StageState,
  type WfEvent,
  type WorkflowState,
} from './workflow.js';

const NOW = '2026-12-03T12:00:00.000Z';
const R = (key: string, dm = false) => ({ key, isDecisionMaker: dm });
const D = (o: Record<string, Decision>) => new Map(Object.entries(o));

describe('evaluateStage', () => {
  const abc = [R('a'), R('b'), R('c', true)];
  it.each([
    [
      'all: everyone approved',
      'all',
      D({ a: 'approved', b: 'approved', c: 'approved' }),
      'approved',
    ],
    [
      'all: one with changes',
      'all',
      D({ a: 'approved', b: 'approved_with_changes', c: 'approved' }),
      'approved_with_changes',
    ],
    ['all: someone still to decide', 'all', D({ a: 'approved', b: 'approved' }), undefined],
    ['all: changes required ends it', 'all', D({ a: 'changes_required' }), 'changes_required'],
    [
      'all: not relevant leaves the count',
      'all',
      D({ a: 'approved', b: 'not_relevant', c: 'approved' }),
      'approved',
    ],
    ['any: first approval', 'any', D({ b: 'approved' }), 'approved'],
    ['any: nothing yet', 'any', D({}), undefined],
    ['dm: others are advisory', 'decision_maker', D({ a: 'changes_required' }), undefined],
    [
      'dm: decision maker asks for changes',
      'decision_maker',
      D({ c: 'changes_required' }),
      'changes_required',
    ],
    [
      'dm: decision maker approves',
      'decision_maker',
      D({ a: 'approved', c: 'approved' }),
      'approved',
    ],
    [
      'dm: only advisory approvals',
      'decision_maker',
      D({ a: 'approved', b: 'approved' }),
      undefined,
    ],
  ] as const)('%s', (_n, rule, ds, outcome) => {
    const r = evaluateStage({ rule }, abc, ds);
    expect(r.outcome).toBe(outcome);
    expect(r.complete).toBe(outcome !== undefined);
  });

  it('decision maker rule with nobody named is blocked', () => {
    expect(evaluateStage({ rule: 'decision_maker' }, [R('a')], D({}))).toEqual({
      complete: false,
      blocked: 'no_eligible_reviewers',
    });
    expect(evaluateStage({ rule: 'all' }, [], D({})).blocked).toBe('no_eligible_reviewers');
  });

  it('quorum is capped at the reviewers still relevant', () => {
    const q = { rule: 'quorum' as const, quorumN: 3 };
    expect(evaluateStage(q, abc, D({ a: 'approved', b: 'approved' })).complete).toBe(false);
    expect(
      evaluateStage(q, abc, D({ a: 'approved', b: 'approved', c: 'not_relevant' })).outcome,
    ).toBe('approved');
    expect(
      evaluateStage({ rule: 'quorum', quorumN: null }, abc, D({ a: 'approved' })).complete,
    ).toBe(true);
    expect(evaluateStage(q, [R('a')], D({ a: 'not_relevant' })).complete).toBe(false);
  });
});

describe('deriveStatus', () => {
  it.each([
    [[], 'draft'],
    [[{ status: 'pending' }], 'draft'],
    [[{ status: 'active' }], 'in_review'],
    [
      [{ status: 'complete', outcome: 'changes_required' }, { status: 'pending' }],
      'changes_required',
    ],
    [[{ status: 'complete', outcome: 'approved' }, { status: 'active' }], 'in_review'],
    [[{ status: 'complete', outcome: 'approved' }, { status: 'pending' }], 'in_review'],
    [[{ status: 'complete', outcome: 'approved' }, { status: 'skipped' }], 'approved'],
    [
      [
        { status: 'complete', outcome: 'approved_with_changes' },
        { status: 'complete', outcome: 'approved' },
      ],
      'approved_with_changes',
    ],
    [[{ status: 'skipped' }], 'in_review'],
  ] as const)('%j → %s', (stages, status) => {
    expect(deriveStatus(stages as never)).toBe(status);
  });
});

function stage(id: string, position: number, over: Partial<StageState> = {}): StageState {
  return {
    id,
    position,
    name: `Stage ${position + 1}`,
    rule: 'all',
    quorumN: null,
    status: 'pending',
    outcome: null,
    startedAt: null,
    dueAt: null,
    completedAt: null,
    deadlineHours: null,
    autoStart: true,
    lockOnApprove: false,
    ...over,
  };
}

const base = (over: Partial<WorkflowState> = {}): WorkflowState => ({
  versionId: 'v1',
  onNewVersion: 'restart_stage',
  stages: [stage('s1', 0)],
  reviewers: [
    { key: 'user:a', stagePosition: 0 },
    { key: 'guest:b', stagePosition: 0, isDecisionMaker: true },
  ],
  decisions: [],
  locked: false,
  ...over,
});

const types = (fx: { type: string }[]) => fx.map((e) => e.type);

describe('next()', () => {
  it('starts the first stage, notifies reviewers and posts to Chat', () => {
    const { state, effects } = next(base(), { type: 'start', dueAt: '2026-12-10T17:00:00Z' }, NOW);
    expect(state.stages[0]).toMatchObject({
      status: 'active',
      startedAt: NOW,
      dueAt: '2026-12-10T17:00:00Z',
    });
    expect(types(effects)).toEqual(['stage_started', 'notify', 'post_to_chat', 'status_changed']);
    expect(effects.at(-1)).toEqual({ type: 'status_changed', from: 'draft', to: 'in_review' });
  });

  it('refuses to start with no stages or when locked', () => {
    expect(() => next(base({ stages: [] }), { type: 'start' }, NOW)).toThrow(WorkflowError);
    expect(() => next(base({ locked: true }), { type: 'start' }, NOW)).toThrow(/locked/);
  });

  it('a deadline in hours sets the due date', () => {
    const s = base({ stages: [stage('s1', 0, { deadlineHours: 48 })] });
    expect(next(s, { type: 'start' }, NOW).state.stages[0]!.dueAt).toBe('2026-12-05T12:00:00.000Z');
  });

  const started = () => next(base(), { type: 'start' }, NOW).state;
  const decide = (s: WorkflowState, key: string, decision: Decision, versionId = 'v1') =>
    next(s, { type: 'decision', key, decision, versionId, stageId: 's1' }, NOW);

  it('approves when everyone approved, and the last approval wins over an earlier change', () => {
    let s = decide(started(), 'user:a', 'changes_required').state;
    expect(deriveStatus(s.stages)).toBe('changes_required');
    // The stage is complete: further decisions are refused until a new version restarts it.
    expect(() => decide(s, 'user:a', 'approved')).toThrow(/not open/);

    s = started();
    const one = decide(s, 'user:a', 'approved');
    expect(types(one.effects)).toEqual(['notify']);
    const two = decide(one.state, 'guest:b', 'approved');
    expect(deriveStatus(two.state.stages)).toBe('approved');
    expect(types(two.effects)).toContain('post_to_chat');
  });

  it('a person deciding again replaces their earlier decision', () => {
    let s = decide(started(), 'user:a', 'approved').state;
    s = decide(s, 'user:a', 'not_relevant').state;
    expect(s.decisions).toHaveLength(1);
    const done = decide(s, 'guest:b', 'approved');
    expect(deriveStatus(done.state.stages)).toBe('approved');
  });

  it('rejects decisions on old versions, unknown or inactive stages, and locked proofs', () => {
    const s = started();
    expect(() => decide(s, 'user:a', 'approved', 'v0')).toThrow(/newer version/);
    expect(() =>
      next(
        s,
        { type: 'decision', key: 'user:a', decision: 'approved', versionId: 'v1', stageId: 'x' },
        NOW,
      ),
    ).toThrow(/No such stage/);
    expect(() => decide(base(), 'user:a', 'approved')).toThrow(/not open/);
    expect(() => decide({ ...s, locked: true }, 'user:a', 'approved')).toThrow(/locked/);
  });

  it('locks on final approval when the stage says so', () => {
    const s = next(
      base({ stages: [stage('s1', 0, { rule: 'any', lockOnApprove: true })] }),
      { type: 'start' },
      NOW,
    ).state;
    const r = decide(s, 'user:a', 'approved');
    expect(r.state.locked).toBe(true);
    expect(types(r.effects)).toContain('lock');
    const u = next(r.state, { type: 'unlock' }, NOW);
    expect(u.state.locked).toBe(false);
    expect(types(u.effects)).toEqual(['unlock']);
    expect(next(u.state, { type: 'unlock' }, NOW).effects).toEqual([]);
  });

  describe('new versions', () => {
    it('restart_stage reopens the stage that asked for changes', () => {
      const s = decide(started(), 'user:a', 'changes_required').state;
      const r = next(s, { type: 'version_uploaded', versionId: 'v2' }, NOW);
      expect(r.state.stages[0]!.status).toBe('active');
      expect(deriveStatus(r.state.stages)).toBe('in_review');
      // Old decisions no longer count.
      expect(decide(r.state, 'guest:b', 'approved', 'v2').state.stages[0]!.status).toBe('active');
    });

    it('restart_all goes back to stage 1', () => {
      const two = base({
        onNewVersion: 'restart_all',
        stages: [stage('s1', 0, { rule: 'any' }), stage('s2', 1)],
        reviewers: [
          { key: 'user:a', stagePosition: 0 },
          { key: 'guest:b', stagePosition: 1 },
        ],
      });
      let s = next(two, { type: 'start' }, NOW).state;
      s = decide(s, 'user:a', 'approved').state;
      expect(s.stages.map((x) => x.status)).toEqual(['complete', 'active']);
      s = next(s, { type: 'version_uploaded', versionId: 'v2' }, NOW).state;
      expect(s.stages.map((x) => x.status)).toEqual(['active', 'pending']);
    });

    it('continue keeps the state, and nothing happens before a review starts or for the same version', () => {
      const s = decide({ ...started(), onNewVersion: 'continue' }, 'user:a', 'approved').state;
      const r = next(s, { type: 'version_uploaded', versionId: 'v2' }, NOW);
      expect(r.state.stages[0]!.status).toBe('active');
      expect(r.effects).toEqual([]);
      expect(next(base(), { type: 'version_uploaded', versionId: 'v2' }, NOW).effects).toEqual([]);
      expect(next(s, { type: 'version_uploaded', versionId: 'v1' }, NOW).state).toEqual(s);
    });

    it('restart_stage after approval reopens the last stage for the new version', () => {
      const s = decide(decide(started(), 'user:a', 'approved').state, 'guest:b', 'approved').state;
      const r = next(s, { type: 'version_uploaded', versionId: 'v2' }, NOW);
      expect(deriveStatus(r.state.stages)).toBe('in_review');
      // Only skipped stages behind: nothing to reopen.
      const skipped = next(started(), { type: 'skip_stage', stageId: 's1' }, NOW).state;
      expect(
        next(skipped, { type: 'version_uploaded', versionId: 'v2' }, NOW).state.stages[0]!.status,
      ).toBe('skipped');
    });
  });

  it('stages without auto-start wait for the owner', () => {
    const two = base({
      stages: [
        stage('s1', 0, { rule: 'any' }),
        stage('s2', 1, { autoStart: false, deadlineHours: 24 }),
      ],
    });
    const r = decide(next(two, { type: 'start' }, NOW).state, 'user:a', 'approved');
    expect(r.state.stages.map((x) => x.status)).toEqual(['complete', 'pending']);
    expect(r.effects).toContainEqual({ type: 'notify', template: 'stage_ready', stageId: 's2' });
  });

  it('auto-started stages chain, and the next stage starts with its own deadline', () => {
    const two = base({
      stages: [stage('s1', 0, { rule: 'any' }), stage('s2', 1, { deadlineHours: 24 })],
      reviewers: [
        { key: 'user:a', stagePosition: 0 },
        { key: 'guest:b', stagePosition: 1 },
      ],
    });
    const r = decide(next(two, { type: 'start' }, NOW).state, 'user:a', 'approved');
    expect(r.state.stages[1]).toMatchObject({
      status: 'active',
      dueAt: '2026-12-04T12:00:00.000Z',
    });
  });

  it('removing the last undecided reviewer can finish the stage', () => {
    const s = decide(started(), 'guest:b', 'approved').state;
    const r = next(s, { type: 'participant_removed', key: 'user:a' }, NOW);
    expect(deriveStatus(r.state.stages)).toBe('approved');
  });

  it('skipping stages', () => {
    const two = base({ stages: [stage('s1', 0), stage('s2', 1, { rule: 'any' })] });
    let s = next(two, { type: 'start' }, NOW).state;
    s = next(s, { type: 'skip_stage', stageId: 's1' }, NOW).state;
    expect(s.stages.map((x) => x.status)).toEqual(['skipped', 'active']);
    expect(() => next(s, { type: 'skip_stage', stageId: 's1' }, NOW)).toThrow(/already finished/);
    expect(() => next(s, { type: 'skip_stage', stageId: 'nope' }, NOW)).toThrow(/No such stage/);
    // Skipping a pending stage doesn't start anything.
    const p = next(
      base({ stages: [stage('s1', 0), stage('s2', 1)] }),
      { type: 'skip_stage', stageId: 's2' },
      NOW,
    );
    expect(p.state.stages.map((x) => x.status)).toEqual(['pending', 'skipped']);
    // Skipping the last active stage finishes the review.
    const last = next(started(), { type: 'skip_stage', stageId: 's1' }, NOW);
    expect(deriveStatus(last.state.stages)).toBe('in_review');
  });

  it('overdue only for an active stage', () => {
    expect(next(started(), { type: 'deadline_passed', stageId: 's1' }, NOW).effects).toEqual([
      { type: 'notify', template: 'overdue', stageId: 's1' },
    ]);
    expect(next(base(), { type: 'deadline_passed', stageId: 's1' }, NOW).effects).toEqual([]);
  });

  it('never returns approved without an approval on the current version in every stage that ran', () => {
    const keys = ['user:a', 'guest:b', 'user:c'];
    const ev: fc.Arbitrary<WfEvent> = fc.oneof(
      fc.constant<WfEvent>({ type: 'start' }),
      fc.record({
        type: fc.constant('decision' as const),
        key: fc.constantFrom(...keys),
        decision: fc.constantFrom<Decision>(
          'approved',
          'approved_with_changes',
          'changes_required',
          'not_relevant',
        ),
        versionId: fc.constantFrom('v1', 'v2', 'v3'),
        stageId: fc.constantFrom('s1', 's2'),
      }),
      fc.record({
        type: fc.constant('version_uploaded' as const),
        versionId: fc.constantFrom('v1', 'v2', 'v3'),
      }),
      fc.record({
        type: fc.constant('participant_removed' as const),
        key: fc.constantFrom(...keys),
      }),
      fc.record({ type: fc.constant('skip_stage' as const), stageId: fc.constantFrom('s1', 's2') }),
      fc.record({
        type: fc.constant('start_stage' as const),
        stageId: fc.constantFrom('s1', 's2'),
      }),
      fc.constant<WfEvent>({ type: 'unlock' }),
    );
    fc.assert(
      fc.property(
        fc.constantFrom('all', 'any', 'decision_maker', 'quorum'),
        fc.constantFrom('restart_stage', 'restart_all', 'continue'),
        fc.array(ev, { maxLength: 30 }),
        (rule, onNewVersion, events) => {
          let s: WorkflowState = base({
            onNewVersion: onNewVersion as WorkflowState['onNewVersion'],
            stages: [stage('s1', 0, { rule: rule as never, quorumN: 2 }), stage('s2', 1)],
            reviewers: [
              { key: 'user:a', stagePosition: 0 },
              { key: 'guest:b', stagePosition: 0, isDecisionMaker: true },
              { key: 'user:c', stagePosition: 1 },
            ],
          });
          for (const e of events) {
            try {
              s = next(s, e, NOW).state;
            } catch (err) {
              if (!(err instanceof WorkflowError)) throw err;
            }
          }
          const status = deriveStatus(s.stages);
          if (status === 'approved' || status === 'approved_with_changes') {
            for (const st of s.stages.filter((x) => x.status === 'complete')) {
              const ok = s.decisions.some((d) => d.stageId === st.id && isApproval(d.decision));
              if (!ok) return false;
            }
          }
          return true;
        },
      ),
      { numRuns: 500 },
    );
  });

  it('labels rules in plain words', () => {
    expect(ruleLabel('all')).toBe('Everyone must approve');
    expect(ruleLabel('any')).toBe('One approval is enough');
    expect(ruleLabel('decision_maker')).toBe('Only the decision maker decides');
    expect(ruleLabel('quorum', 2)).toBe('2 approvals needed');
    expect(ruleLabel('quorum')).toBe('1 approval needed');
  });
});

describe('start_stage', () => {
  const two = () =>
    base({
      stages: [stage('s1', 0, { rule: 'any' }), stage('s2', 1, { autoStart: false })],
      reviewers: [
        { key: 'user:a', stagePosition: 0 },
        { key: 'user:c', stagePosition: 1 },
      ],
    });
  const approveFirst = () =>
    next(
      next(two(), { type: 'start' }, NOW).state,
      { type: 'decision', key: 'user:a', decision: 'approved', versionId: 'v1', stageId: 's1' },
      NOW,
    ).state;

  it('starts a waiting stage once the earlier ones are approved', () => {
    const s = approveFirst();
    expect(deriveStatus(s.stages)).toBe('in_review');
    const r = next(s, { type: 'start_stage', stageId: 's2', dueAt: '2026-12-09T12:00:00Z' }, NOW);
    expect(r.state.stages[1]).toMatchObject({ status: 'active', dueAt: '2026-12-09T12:00:00Z' });
    expect(r.effects.map((e) => e.type)).toEqual(['stage_started', 'notify']);
  });

  it('refuses unknown, started, blocked and locked stages', () => {
    expect(() => next(two(), { type: 'start_stage', stageId: 'x' }, NOW)).toThrow(/No such/);
    expect(() => next(two(), { type: 'start_stage', stageId: 's2' }, NOW)).toThrow(/earlier/);
    const running = next(two(), { type: 'start' }, NOW).state;
    expect(() => next(running, { type: 'start_stage', stageId: 's1' }, NOW)).toThrow(/already/);
    const changes = next(
      running,
      {
        type: 'decision',
        key: 'user:a',
        decision: 'changes_required',
        versionId: 'v1',
        stageId: 's1',
      },
      NOW,
    ).state;
    expect(() => next(changes, { type: 'start_stage', stageId: 's2' }, NOW)).toThrow(/earlier/);
    expect(() =>
      next({ ...approveFirst(), locked: true }, { type: 'start_stage', stageId: 's2' }, NOW),
    ).toThrow(/locked/);
  });

  it('a stage after a skipped one can start, and one with nobody undecided settles at once', () => {
    let s = next(two(), { type: 'skip_stage', stageId: 's1' }, NOW).state;
    s = next(s, { type: 'start_stage', stageId: 's2' }, NOW).state;
    expect(s.stages[1]!.status).toBe('active');
    const empty = base({
      stages: [
        stage('s1', 0, { rule: 'any' }),
        stage('s2', 1, { autoStart: false, rule: 'quorum' }),
      ],
      reviewers: [{ key: 'user:a', stagePosition: 0 }],
    });
    let e = next(empty, { type: 'start' }, NOW).state;
    e = next(
      e,
      { type: 'decision', key: 'user:a', decision: 'approved', versionId: 'v1', stageId: 's1' },
      NOW,
    ).state;
    // A quorum stage with no reviewers can't complete: it stays active for someone to be added.
    expect(next(e, { type: 'start_stage', stageId: 's2' }, NOW).state.stages[1]!.status).toBe(
      'active',
    );
  });
});

describe('remindersDue', () => {
  const H = 3_600_000;
  const DUE = '2026-12-10T12:00:00.000Z';
  const at = (hours: number) => new Date(Date.parse(DUE) + hours * H).toISOString();
  const active = { status: 'active' as const, startedAt: '2026-12-01T12:00:00.000Z', dueAt: DUE };
  const due = (now: string, sent: string[] = [], plan = DEFAULT_REMINDERS, st = active) =>
    remindersDue(st, plan, new Set(sent), now).map((r) => r.key);

  it('nothing for stages that are not active or have no due date', () => {
    expect(due(at(1), [], DEFAULT_REMINDERS, { ...active, status: 'pending' as never })).toEqual(
      [],
    );
    expect(due(at(1), [], DEFAULT_REMINDERS, { ...active, dueAt: null as never })).toEqual([]);
  });

  it('a day ahead, then on the day, then every 48 hours, escalating after 72', () => {
    expect(due(at(-30))).toEqual([]);
    expect(due(at(-24))).toEqual(['before:24']);
    expect(due(at(-2), ['before:24'])).toEqual([]);
    expect(due(at(0))).toEqual(['due']);
    expect(due(at(5), ['due'])).toEqual([]);
    expect(due(at(48), ['due'])).toEqual(['after:1']);
    expect(due(at(72), ['due', 'after:1'])).toEqual(['escalate']);
    expect(due(at(96), ['due', 'after:1', 'escalate'])).toEqual(['after:2']);
    // Never more than the cap.
    expect(due(at(48 * 40), ['after:5', 'escalate'])).toEqual([]);
  });

  it('sends only the latest pre-due reminder, and none from before the stage began', () => {
    const plan = { ...DEFAULT_REMINDERS, beforeHours: [72, 24, 0] };
    expect(due(at(-10), [], plan)).toEqual(['before:24']);
    expect(due(at(-10), ['before:24'], plan)).toEqual([]);
    // Started 12 hours before the due date: the 24-hour reminder would predate the start.
    expect(due(at(-10), [], plan, { ...active, startedAt: at(-12) })).toEqual([]);
    expect(due(at(-10), [], plan, { ...active, startedAt: null })).toEqual(['before:24']);
  });

  it('a server that was down catches up with one reminder, and plans can turn things off', () => {
    expect(due(at(200))).toEqual(['after:4', 'escalate']);
    const off = { beforeHours: [], atDue: false, everyHoursAfter: 0, escalateAfterHours: 0 };
    expect(due(at(-1), [], off)).toEqual([]);
    expect(due(at(500), [], off)).toEqual([]);
  });
});
