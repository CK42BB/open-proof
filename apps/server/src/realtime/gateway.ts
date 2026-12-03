// SPDX-License-Identifier: AGPL-3.0-only
// WebSocket endpoint: GET /api/v1/ws (session cookie, ?token=<api token> for bots, or a guest
// session cookie). Guest connections carry their proof scope; it's re-checked every 5 minutes
// and immediately after sharing changes (refreshGuestScopes).
// Adapted from Chat apps/server/src/realtime/gateway.ts @ 6faa2f5.
import type { FastifyInstance } from 'fastify';
import type { ClientFrame } from '@opensuite/proof-shared';
import type { Ctx } from '../context.js';
import { ulid } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { resolveAuth } from '../modules/auth/sessions.js';
import { guestProofIds } from '../modules/proofs/access.js';
import { loadGuestSession } from '../modules/sharing/sessions.js';
import type { Conn } from './hub.js';

const RESCOPE_MS = 5 * 60_000;

/** Recompute a guest connection's scope; close it when the session or link has ended. */
async function rescope(ctx: Ctx, conn: Conn) {
  const principal = await loadGuestSession(ctx, { id: conn.guestSessionId! });
  if (!principal) return ctx.hub.dropGuest(conn, null);
  const ids = new Set(await guestProofIds(ctx, principal));
  const lost = [...(conn.proofIds ?? [])].filter((id) => !ids.has(id));
  conn.guestId = principal.guest?.id ?? null;
  conn.proofIds = ids;
  for (const proofId of lost) ctx.hub.sendTo(conn, 'access.revoked', { proofId });
  if (!ids.size) ctx.hub.dropGuest(conn, null);
}

/** Re-check guest connections now (after a link is revoked or a guest is removed). */
export async function refreshGuestScopes(
  ctx: Ctx,
  filter: { guestId?: string; linkId?: string } = {},
) {
  for (const conn of ctx.hub.guestConns()) {
    if (filter.guestId && conn.guestId !== filter.guestId) continue;
    if (filter.linkId) {
      const s = await ctx.db
        .selectFrom('guest_sessions')
        .select('share_link_id')
        .where('id', '=', conn.guestSessionId!)
        .executeTakeFirst();
      if (s && s.share_link_id !== filter.linkId) continue;
    }
    await rescope(ctx, conn).catch((err) => ctx.log.warn({ err }, 'guest rescope failed'));
  }
}

export function gatewayRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/ws', { websocket: true }, async (socket, req) => {
    // Browsers can't set headers on WebSocket; bots may pass ?token=.
    const q = req.query as { token?: string };
    if (q.token && !req.headers.authorization) req.headers.authorization = `Bearer ${q.token}`;
    const auth = req.auth ?? (await resolveAuth(ctx, req));
    const guest = auth ? null : req.guest;
    if (!auth && !guest) {
      socket.close(4401, 'unauthorized');
      return;
    }
    const conn: Conn = auth
      ? {
          id: ulid(),
          kind: 'user',
          userId: auth.user.id,
          sessionId: auth.sessionId,
          socket,
          seq: 0,
        }
      : {
          id: ulid(),
          kind: 'guest',
          userId: guest!.id,
          sessionId: null,
          guestSessionId: guest!.session.id,
          guestId: guest!.guest?.id ?? null,
          proofIds: new Set(await guestProofIds(ctx, guest!)),
          socket,
          seq: 0,
        };
    ctx.hub.add(conn);
    ctx.hub.sendToConn(conn.id, 'hello', {
      connectionId: conn.id,
      serverTime: nowIso(),
      userId: conn.userId,
      principal: conn.kind,
    });

    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 30_000);
    const scope =
      conn.kind === 'guest'
        ? setInterval(() => void rescope(ctx, conn).catch(() => {}), RESCOPE_MS)
        : null;
    socket.on('pong', () => (alive = true));

    socket.on('message', (raw) => {
      alive = true;
      let frame: ClientFrame;
      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (frame.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
    });

    socket.on('close', () => {
      clearInterval(ping);
      if (scope) clearInterval(scope);
      ctx.hub.remove(conn);
      if (conn.kind === 'user')
        ctx.db
          .updateTable('users')
          .set({ last_seen_at: nowIso() })
          .where('id', '=', conn.userId)
          .execute()
          .catch(() => {});
    });
  });
}
