// SPDX-License-Identifier: AGPL-3.0-only
// In-memory connection registry and event fan-out. Single-node by design; a fork that needs
// several nodes can replace the send path with Redis or Postgres LISTEN/NOTIFY.
// Adapted from Chat apps/server/src/realtime/hub.ts @ 6faa2f5 (presence and channels removed;
// Proof adds per-connection visibility predicates for proof/project scopes in M1).
import type { ServerEventMap, ServerEventType } from '@opensuite/proof-shared';
import type { WebSocket } from 'ws';

export interface Conn {
  id: string;
  userId: string;
  sessionId: string | null;
  socket: WebSocket;
  seq: number;
}

export class Hub {
  private conns = new Map<string, Conn>();
  private byUser = new Map<string, Set<Conn>>();

  add(conn: Conn) {
    this.conns.set(conn.id, conn);
    let set = this.byUser.get(conn.userId);
    if (!set) this.byUser.set(conn.userId, (set = new Set()));
    set.add(conn);
  }

  remove(conn: Conn) {
    if (!this.conns.delete(conn.id)) return;
    const set = this.byUser.get(conn.userId);
    set?.delete(conn);
    if (set && set.size === 0) this.byUser.delete(conn.userId);
  }

  isOnline(userId: string) {
    return this.byUser.has(userId);
  }

  connectionCount() {
    return this.conns.size;
  }

  private send(conn: Conn, type: string, data: unknown) {
    if (conn.socket.readyState !== 1) return;
    conn.seq += 1;
    conn.socket.send(JSON.stringify({ type, seq: conn.seq, data }));
  }

  sendToConn<K extends ServerEventType>(connId: string, type: K, data: ServerEventMap[K]) {
    const c = this.conns.get(connId);
    if (c) this.send(c, type, data);
  }

  sendToUsers<K extends ServerEventType>(
    userIds: Iterable<string>,
    type: K,
    data: ServerEventMap[K],
  ) {
    for (const uid of new Set(userIds))
      for (const c of this.byUser.get(uid) ?? []) this.send(c, type, data);
  }

  /** Every signed-in internal user. Never used for proof-scoped events (those are filtered). */
  broadcast<K extends ServerEventType>(type: K, data: ServerEventMap[K]) {
    for (const c of this.conns.values()) this.send(c, type, data);
  }

  /** Disconnect all sockets for a session (logout / revoke) or a whole user (deactivation). */
  kick(filter: { sessionId?: string; userId?: string }) {
    for (const c of [...this.conns.values()]) {
      if (
        (filter.sessionId && c.sessionId === filter.sessionId) ||
        (filter.userId && c.userId === filter.userId)
      ) {
        this.send(c, 'session.revoked', {});
        c.socket.close(4001, 'session revoked');
        this.remove(c);
      }
    }
  }

  closeAll() {
    for (const c of this.conns.values()) c.socket.close(1001, 'server shutting down');
    this.conns.clear();
    this.byUser.clear();
  }
}
