---
name: proof-workflow-decisions
description: Build OpenProof's decisions and workflow engine - decision types, append-only decision records with version SHA-256, stage rules (all/any/decision maker/quorum), the pure workflow state machine and status derivation, new-version behaviour, reminders and escalation, locks, on-behalf decisions, the open-comments guard, notifications fan-out and the approval certificate PDF. Use for any work in products/proof/server/src/modules/workflow, shared/src/workflow.ts, or decision/approval UI.
---

# Decisions and workflows

Read PRD §6.8, §8.4 (`workflows`, `proof_stages`, `decisions`), §8.9 and Appendix A first. Two rules matter more than anything else:

1. **Decisions are evidence.** They are append-only, tied to the SHA-256 of the exact source reviewed, and never edited.
2. **Status is derived, never stored by hand.** `proofs.status` is a cache, recomputed from stages in the same transaction as any change.

## 1. Pure core (`shared/src/workflow.ts`)

**Tested reference implementation** for stage evaluation and status derivation (passes 14 cases covering every rule, _not relevant_ handling and quorum capping):

```ts
const APPROVE = new Set(['approved', 'approved_with_changes']);
export type Decision = 'approved' | 'approved_with_changes' | 'changes_required' | 'not_relevant';
export type Rule = 'all' | 'any' | 'decision_maker' | 'quorum';

export function evaluateStage(
  stage: { rule: Rule; quorumN?: number },
  reviewers: Array<{ key: string; isDecisionMaker?: boolean }>,
  decisions: Map<string, Decision>, // latest decision per principal for this version+stage
): {
  complete: boolean;
  outcome?: 'approved' | 'approved_with_changes' | 'changes_required';
  blocked?: string;
} {
  const relevant = reviewers.filter((r) => decisions.get(r.key) !== 'not_relevant');
  const authority =
    stage.rule === 'decision_maker' ? relevant.filter((r) => r.isDecisionMaker) : relevant;
  const ds = authority.map((r) => decisions.get(r.key)).filter(Boolean) as Decision[];
  if (ds.includes('changes_required')) return { complete: true, outcome: 'changes_required' };
  const approvals = ds.filter((d) => APPROVE.has(d));
  const withChanges = approvals.includes('approved_with_changes');
  const ok = (o: 'approved') => ({
    complete: true,
    outcome: withChanges ? ('approved_with_changes' as const) : o,
  });
  switch (stage.rule) {
    case 'any':
      return approvals.length >= 1 ? ok('approved') : { complete: false };
    case 'quorum':
      return relevant.length > 0 &&
        approvals.length >= Math.min(stage.quorumN ?? 1, relevant.length)
        ? ok('approved')
        : { complete: false };
    case 'decision_maker':
    case 'all':
      if (authority.length === 0) return { complete: false, blocked: 'no_eligible_reviewers' };
      return approvals.length === authority.length ? ok('approved') : { complete: false };
  }
}

export function deriveStatus(stages: Array<{ status: string; outcome?: string }>) {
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
```

**Rule semantics** (documented to users in the workflow editor, in plain words):

| Rule           | Stage completes when                                                                            | User-facing label                 |
| -------------- | ----------------------------------------------------------------------------------------------- | --------------------------------- |
| all            | everyone (except those who marked _not relevant_) approved; anyone's _changes required_ ends it | "Everyone must approve"           |
| any            | the first approval; any _changes required_ ends it                                              | "One approval is enough"          |
| decision_maker | the decision maker(s) decide; others' decisions are advisory                                    | "Only the decision maker decides" |
| quorum N       | N approvals (capped at the number of relevant reviewers); any _changes required_ ends it        | "{N} approvals needed"            |

**Transition function:**

```ts
next(state: WorkflowState, event: WfEvent, now: string) → { state: WorkflowState; effects: Effect[] }
```

- **Events:**
  - `start{stages}`
  - `decision{principal, decision, versionId}`
  - `version_uploaded{versionId}`
  - `deadline_passed{stageId}`
  - `participant_removed{principal}`
  - `skip_stage{stageId, by}`
  - `unlock{by}`
- **Effects:**
  - `notify{to, template, data}`
  - `schedule_reminder{stageId, at}`
  - `cancel_reminders{stageId}`
  - `lock`
  - `post_to_chat{template}`
  - `emit_webhook{type}`
  - `audit{action}`
- **On stage completion with _approved_:** activate the next pending stage (`started_at=now`, `due_at=now+deadline_hours`) if `auto_start`; otherwise notify the proof owner "Ready for {next stage}". If it was the last stage: `lock` when `lock_on_approve`, then `post_to_chat` + `emit_webhook('proof.approved')`.
- **On _changes_required_:** the stage completes with that outcome and the owner is notified. Later stages stay pending.
- **`version_uploaded`** per `workflows.on_new_version`:
  - `restart_stage` (default): reset the active or failed stage to active, clear its decisions (they stay in the record, scoped to the old version), and re-notify its reviewers;
  - `restart_all`: reset all stages to pending and activate stage 1;
  - `continue`: keep the state; decisions on old versions don't count toward the new one.

  Decisions always count **per version**. A stage evaluates only decisions whose `version_id` equals the proof's current version.

Property-test the machine with fast-check (MIT): random event sequences never produce an _approved_ proof without an approve-type decision on the current version in every non-skipped stage.

## 2. Recording a decision (server, one transaction)

1. Load the proof, current version and active stage. `canDecide(actor, proof, stage)` is required.
   - Guests need `email_verified_at`.
   - Share-link visitors need `can_decide` + a verified email.
   - Deciding on a non-current version is rejected: "A newer version is available. Review v{n} to decide."
2. **Open-comments guard (D-11):** if `require_confirm_open_comments` and open _everyone_-visible threads exist on this version, the request must carry `confirmOpenComments: n` matching the server count. Otherwise return 409 with the count so the UI shows the guard.
3. Insert `decisions` with these snapshots:
   - `version_sha256` and the principal's email and name, frozen at decision time;
   - `open_threads_count`;
   - `ip` and `user_agent`, subject to the org's IP retention setting;
   - `recorded_by_user_id` + `on_behalf_reason` for D-10.
   - If the same principal already decided on this version and stage, set `superseded_by` on the old row; never delete it.
4. Run `evaluateStage` → `next()` → persist stage changes → recompute `proofs.status` with `deriveStatus` → write `activity` → apply effects (in-transaction where possible, else enqueue).
5. Publish `decision.created` (and `stage.completed`, `proof.status_changed` when applicable) **after commit**.

`decisions` rows are never UPDATEd except for `superseded_by`. Enforce it in code review and with a test that greps the repository for `updateTable('decisions')` outside the one allowed helper.

## 3. Reminders and escalation (P1)

- On stage activation: schedule reminders from `reminder_cadence_json` (default: 24 h before due, at due, then every 48 h overdue, max 3).
- A reminder goes only to reviewers who haven't decided. Escalation (after the 2nd overdue reminder) notifies the stage owner/producer with a one-click **Nudge**.
- All reminder jobs are idempotent: key `reminder:<stageId>:<slot>`. Cancel on completion.

## 4. Locks (D-12)

`locked_at` blocks new comments, versions and decisions. Unlock needs manager role + a reason, writes the audit log, and posts an activity entry. The UI shows "Approved and locked on {date} by {rule}" with an Unlock action for managers.

## 5. Notifications fan-out

Map effects to `core-notify` templates. Each template has a subject, plain-text and HTML bodies, a guest-safe variant (no internal names when S-5 is on), and a one-click "Turn these off" link.

| Template               | To                            | Channel default                   |
| ---------------------- | ----------------------------- | --------------------------------- |
| `review_requested`     | stage reviewers               | email immediately + in-app + push |
| `decision_made`        | proof owner, followers        | in-app + digest                   |
| `changes_required`     | proof owner, uploader         | email immediately                 |
| `stage_ready`          | proof owner                   | in-app + email                    |
| `proof_approved`       | owner, project managers, Chat | email + Chat post                 |
| `reminder` / `overdue` | pending reviewers             | email                             |

## 6. Approval certificate (D-8, `pdf-lib`)

- Generate on demand: `GET /api/v1/proofs/:id/certificate.pdf?version=…`. Cache by (proofId, last decision id).
- Layout: A4/Letter by org locale; suite and product names from `brand.json`. Sections per PRD Appendix A, footer text verbatim ("…It is not an electronic signature.").
- Include a verification URL `/verify/<certificateId>`. The page shows the same decisions live to authorized users, and to anyone holding the certificate ID it shows only the proof name, version hashes and decision count.
- Fonts: embed an OFL-licensed font shipped in `brand/assets/fonts/` (record it in `REUSE.toml`).

## 7. UI

- **Decision bar** (sticky at the bottom of the viewer for participants in the active stage): "Your decision on v3", four buttons, optional note, guard sheet. After deciding, show what happens next ("Ana and 1 other still need to decide").
- **Stage strip** in the proof header: chips per stage with status icon, label and avatars with per-person state (✓ approved, ↻ changes, … pending, — not relevant). Keyboard focusable, with details on Enter.
- **Workflow editor** (P1): an ordered list of stage cards (name, reviewers, rule, deadline, auto-start, lock), a live sentence preview ("Internal team (everyone) → Client (Ana decides) → locks when approved"), and save as template.

## 8. Tests

- **Unit:** all `evaluateStage`/`deriveStatus` cases plus property tests on `next()`.
- **Integration:**
  - guard 409 then confirm;
  - decide on an old version (rejected);
  - supersede flow;
  - `restart_stage` on new version;
  - quorum with _not relevant_;
  - lock blocks comment/version/decision;
  - a guest without a verified email can't decide.
- **Golden test:** the certificate PDF text extraction matches a golden snapshot (hashes, names, footer).
- **e2e:** two-stage workflow (internal everyone → client decision maker on mobile viewport) through to approval, Chat post received by a mock webhook.
