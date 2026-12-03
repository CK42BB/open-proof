// SPDX-License-Identifier: AGPL-3.0-only
// Project-scoped fan-out (PRD §8.8): an event about a project reaches only the people who can
// see it — its members and the org's active owners and admins. Guests (M2) get their own,
// narrower predicate.
import type { ServerEventMap, ServerEventType } from '@opensuite/proof-shared';
import type { Ctx } from '../context.js';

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

export async function publishToProject<K extends ServerEventType>(
  ctx: Ctx,
  projectId: string,
  type: K,
  data: ServerEventMap[K],
) {
  ctx.hub.sendToUsers(await projectAudience(ctx, projectId), type, data);
}
