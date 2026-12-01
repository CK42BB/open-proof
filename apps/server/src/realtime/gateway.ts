// SPDX-License-Identifier: AGPL-3.0-only
// WebSocket endpoint: GET /api/v1/ws (session cookie, or ?token=<api token> for bots).
// Adapted from Chat apps/server/src/realtime/gateway.ts @ 6faa2f5.
import type { FastifyInstance } from 'fastify';
import type { ClientFrame } from '@opensuite/proof-shared';
import type { Ctx } from '../context.js';
import { ulid } from '../lib/ids.js';
import { nowIso } from '../lib/time.js';
import { resolveAuth } from '../modules/auth/sessions.js';
import type { Conn } from './hub.js';

export function gatewayRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/ws', { websocket: true }, async (socket, req) => {
    // Browsers can't set headers on WebSocket; bots may pass ?token=.
    const q = req.query as { token?: string };
    if (q.token && !req.headers.authorization) req.headers.authorization = `Bearer ${q.token}`;
    const auth = req.auth ?? (await resolveAuth(ctx, req));
    if (!auth) {
      socket.close(4401, 'unauthorized');
      return;
    }
    const conn: Conn = {
      id: ulid(),
      userId: auth.user.id,
      sessionId: auth.sessionId,
      socket,
      seq: 0,
    };
    ctx.hub.add(conn);
    ctx.hub.sendToConn(conn.id, 'hello', {
      connectionId: conn.id,
      serverTime: nowIso(),
      userId: auth.user.id,
    });

    let alive = true;
    const ping = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 30_000);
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
      ctx.hub.remove(conn);
      ctx.db
        .updateTable('users')
        .set({ last_seen_at: nowIso() })
        .where('id', '=', conn.userId)
        .execute()
        .catch(() => {});
    });
  });
}
