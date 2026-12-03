// SPDX-License-Identifier: AGPL-3.0-only
// Scoped fan-out (PRD §8.8, skill proof-external-review-security §5).
//  - Project events reach the project's members and the org's active owners and admins.
//  - Proof events also reach internal reviewers who aren't project members, and guest
//    connections whose scope includes the proof — unless the event is internal-only.
//  - Payloads that differ by audience (counts, review state) are built per audience, so an
//    internal value is never serialized onto a guest socket.
import type { ServerEventMap, ServerEventType } from '@opensuite/proof-shared';
import type { Ctx } from '../context.js';
import type { Conn } from './hub.js';

export async function projectAudience(ctx: Ctx, projectId: string): Promise<string[]> {
  const rows = await ctx.db
    .selectFrom('users')
    .select('users.id')
    .where('users.deactivated_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('users.role', 'in', ['owner', 'admin']),
        eb(
          'users.id',
          'in',
          eb.selectFrom('project_members').select('user_id').where('project_id', '=', projectId),
        ),
      ]),
    )
    .execute();
  return rows.map((r) => r.id);
}

export async function proofAudience(ctx: Ctx, projectId: string, proofId: string) {
  const ids = new Set(await projectAudience(ctx, projectId));
  const reviewers = await ctx.db
    .selectFrom('participants')
    .innerJoin('users', 'users.id', 'participants.principal_id')
    .select('users.id')
    .where('participants.proof_id', '=', proofId)
    .where('participants.principal_type', '=', 'user')
    .where('users.deactivated_at', 'is', null)
    .execute();
  for (const r of reviewers) ids.add(r.id);
  return [...ids];
}

/** Project-level events: internal people only (guests never see project lists). */
export async function publishToProject<K extends ServerEventType>(
  ctx: Ctx,
  projectId: string,
  type: K,
  data: ServerEventMap[K],
) {
  ctx.hub.sendToUsers(await projectAudience(ctx, projectId), type, data);
}

export type Audience = { kind: 'internal' } | { kind: 'guest'; conn: Conn };

export interface ProofEventOptions<K extends ServerEventType> {
  /** Never sent to guests (internal threads and their comments). */
  internalOnly?: boolean;
  /**
   * Build the guest payload per connection (null: skip that connection). Without it, guests
   * get the same payload as internal people, so only use that for guest-safe data.
   */
  forGuest?: (conn: Conn) => Promise<ServerEventMap[K] | null> | ServerEventMap[K] | null;
}

export async function publishToProof<K extends ServerEventType>(
  ctx: Ctx,
  proof: { id: string; project_id: string },
  type: K,
  data: ServerEventMap[K],
  opts: ProofEventOptions<K> = {},
) {
  ctx.hub.sendToUsers(await proofAudience(ctx, proof.project_id, proof.id), type, data);
  if (opts.internalOnly) return;
  for (const conn of ctx.hub.guestConnsFor(proof.id)) {
    const payload = opts.forGuest ? await opts.forGuest(conn) : data;
    if (payload) ctx.hub.sendTo(conn, type, payload);
  }
}
