// SPDX-License-Identifier: AGPL-3.0-only
// The activity timeline per proof (PRD Q-6): uploads, comments, review stages, decisions, locks,
// shares, labels and certificates. Rows are append-only (inserted here, deleted only with their
// proof). Recording also marks the project as active, which retention reads (PRD C-3).
import type { ActivityItem, ActivityType, PrincipalType } from '@opensuite/proof-shared';
import type { Kysely, Transaction } from 'kysely';
import type { Ctx } from '../../context.js';
import { json } from '../../db/index.js';
import type { Database } from '../../db/schema.js';
import { ulid } from '../../lib/ids.js';
import { nowIso } from '../../lib/time.js';
import type { ProofAccess } from '../proofs/access.js';
import { personFor } from '../workflow/service.js';

type Db = Kysely<Database> | Transaction<Database>;
type Data = ActivityItem['data'];

export interface ActivityInput {
  projectId: string;
  proofId: string;
  actor: { type: PrincipalType; id: string } | null;
  type: ActivityType;
  data?: Data;
}

export async function recordActivity(db: Db, a: ActivityInput) {
  const now = nowIso();
  await db
    .insertInto('activity')
    .values({
      id: ulid(),
      project_id: a.projectId,
      proof_id: a.proofId,
      actor_type: a.actor?.type ?? null,
      actor_id: a.actor?.id ?? null,
      type: a.type,
      data_json: JSON.stringify(a.data ?? {}),
      created_at: now,
    })
    .execute();
  await touchProject(db, a.projectId, now);
}

/** Something happened in a project (retention's "last activity"). */
export async function touchProject(db: Db, projectId: string, at = nowIso()) {
  await db
    .updateTable('projects')
    .set({ last_activity_at: at })
    .where('id', '=', projectId)
    .execute();
}

/** Record without failing the caller: the timeline is a convenience, not the evidence. */
export async function noteActivity(ctx: Ctx, a: ActivityInput) {
  await recordActivity(ctx.db, a).catch((err) =>
    ctx.log.warn({ err, type: a.type }, 'activity not recorded'),
  );
}

export async function listActivity(
  ctx: Ctx,
  pa: ProofAccess,
  q: { before?: string; limit: number },
): Promise<ActivityItem[]> {
  let query = ctx.db
    .selectFrom('activity')
    .selectAll()
    .where('proof_id', '=', pa.proof.id)
    .orderBy('id', 'desc')
    .limit(q.limit);
  if (q.before) query = query.where('id', '<', q.before);
  const rows = await query.execute();
  const users = [...new Set(rows.filter((r) => r.actor_type === 'user').map((r) => r.actor_id!))];
  const guests = [...new Set(rows.filter((r) => r.actor_type === 'guest').map((r) => r.actor_id!))];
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
  return rows.map((r) => ({
    id: r.id,
    proofId: r.proof_id,
    type: r.type as ActivityType,
    actor:
      r.actor_type && r.actor_id
        ? personFor(
            pa,
            { type: r.actor_type as PrincipalType, id: r.actor_id },
            names.get(`${r.actor_type}:${r.actor_id}`),
          )
        : null,
    data: json<Data>(r.data_json, {}),
    createdAt: r.created_at,
  }));
}
