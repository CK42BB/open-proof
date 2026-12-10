// SPDX-License-Identifier: AGPL-3.0-only
// Review reminders (PRD D-9): before, at and after each running stage's due date, the reviewers
// who haven't decided get a reminder (in the app and by email); a stage that stays overdue is
// escalated once to the proof's owner and the project's managers. The schedule is a pure
// function (shared remindersDue); this job finds the stages, sends, and records what it sent.
import {
  remindersDue,
  type DueReminder,
  type ReminderPlan,
  type StageStatus,
} from '@opensuite/proof-shared';
import type { Ctx } from '../context.js';
import { json } from '../db/index.js';
import { nowIso } from '../lib/time.js';
import { noteActivity } from '../modules/activity/service.js';
import { notifyPeople, type PrincipalRef } from '../modules/notifications/service.js';

export const when = (iso: string) => `${new Date(iso).toUTCString().slice(0, 22)} UTC`;

export async function sendReminders(ctx: Ctx) {
  const now = nowIso();
  const stages = await ctx.db
    .selectFrom('proof_stages as st')
    .innerJoin('proofs as p', 'p.id', 'st.proof_id')
    .innerJoin('projects as pr', 'pr.id', 'p.project_id')
    .select([
      'st.id',
      'st.name',
      'st.position',
      'st.status',
      'st.started_at',
      'st.due_at',
      'st.reminders_json',
      'st.reminders_sent_json',
      'p.id as proof_id',
      'p.name as proof_name',
      'p.owner_id',
      'p.project_id',
      'p.current_version_id',
    ])
    .where('st.status', '=', 'active')
    .where('st.due_at', 'is not', null)
    .where('p.locked_at', 'is', null)
    .where('pr.status', '=', 'active')
    .limit(2000)
    .execute();
  let sentCount = 0;
  for (const st of stages) {
    const plan = json<ReminderPlan | null>(st.reminders_json, null) ?? ctx.settings.get().reminders;
    const sent = json<string[]>(st.reminders_sent_json, []);
    const due = remindersDue(
      { status: st.status as StageStatus, startedAt: st.started_at, dueAt: st.due_at },
      plan,
      new Set(sent),
      now,
    );
    if (!due.length) continue;
    // Claim the reminders first (another node or a slow tick must not send them twice).
    const claimed = await ctx.db
      .updateTable('proof_stages')
      .set({ reminders_sent_json: JSON.stringify([...sent, ...due.map((d) => d.key)]) })
      .where('id', '=', st.id)
      .where('reminders_sent_json', '=', st.reminders_sent_json)
      .executeTakeFirst();
    if (!Number(claimed.numUpdatedRows)) continue;
    const waiting = await waitingOn(ctx, st);
    for (const r of due) {
      await send(ctx, st, r, waiting);
      sentCount++;
    }
    await noteActivity(ctx, {
      projectId: st.project_id,
      proofId: st.proof_id,
      actor: null,
      type: 'reminder.sent',
      data: { stage: st.name, kinds: due.map((d) => d.kind).join(','), waiting: waiting.length },
    });
  }
  return sentCount;
}

/** Reviewers in a running stage who haven't decided on the current version. */
export async function waitingOn(
  ctx: Ctx,
  st: { id: string; proof_id: string; position: number; current_version_id: string | null },
): Promise<PrincipalRef[]> {
  const reviewers = await ctx.db
    .selectFrom('participants')
    .select(['principal_type', 'principal_id'])
    .where('proof_id', '=', st.proof_id)
    .where('stage_position', '=', st.position)
    .where('role', 'in', ['reviewer', 'decision_maker'])
    .execute();
  const decided = new Set(
    (
      await ctx.db
        .selectFrom('decisions')
        .select(['principal_type', 'principal_id'])
        .where('proof_id', '=', st.proof_id)
        .where('stage_id', '=', st.id)
        .where('version_id', '=', st.current_version_id ?? '')
        .where('superseded_by', 'is', null)
        .execute()
    ).map((d) => `${d.principal_type}:${d.principal_id}`),
  );
  return reviewers
    .filter((r) => !decided.has(`${r.principal_type}:${r.principal_id}`))
    .map((r) => ({ type: r.principal_type as PrincipalRef['type'], id: r.principal_id }));
}

async function send(
  ctx: Ctx,
  st: {
    proof_id: string;
    proof_name: string;
    owner_id: string;
    project_id: string;
    name: string;
    due_at: string | null;
  },
  r: DueReminder,
  waiting: PrincipalRef[],
) {
  const url = `/proofs/${st.proof_id}`;
  if (r.kind === 'escalate') {
    const managers = await ctx.db
      .selectFrom('project_members')
      .select('user_id')
      .where('project_id', '=', st.project_id)
      .where('role', '=', 'manager')
      .execute();
    await notifyPeople(
      ctx,
      [
        { type: 'user', id: st.owner_id },
        ...managers.map((m) => ({ type: 'user' as const, id: m.user_id })),
      ],
      {
        kind: 'overdue',
        proofId: st.proof_id,
        threadId: null,
        actor: null,
        title: `${st.proof_name} is overdue in “${st.name}”`,
        text: `${waiting.length === 1 ? '1 reviewer hasn’t' : `${waiting.length} reviewers haven’t`} decided. It was due ${when(st.due_at!)}. You can remind them, record a decision they gave you, or skip the stage.`,
        url: `${url}?panel=review`,
        urgent: true,
      },
    );
    return;
  }
  if (!waiting.length) return;
  const title =
    r.kind === 'due_soon'
      ? `Reminder: ${st.proof_name} is due ${when(st.due_at!)}`
      : r.kind === 'due'
        ? `${st.proof_name} is due now`
        : `${st.proof_name} is overdue`;
  await notifyPeople(ctx, waiting, {
    kind: r.kind === 'due_soon' ? 'due_soon' : 'overdue',
    proofId: st.proof_id,
    threadId: null,
    actor: null,
    title,
    text: `Your decision is needed in “${st.name}”.`,
    url,
    urgent: true,
  });
}
