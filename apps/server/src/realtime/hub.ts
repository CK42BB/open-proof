// SPDX-License-Identifier: AGPL-3.0-only
// In-memory connection registry and event fan-out. Single-node by design; a fork that needs
// several nodes can replace the send path with Redis or Postgres LISTEN/NOTIFY.
// Adapted from Chat apps/server/src/realtime/hub.ts @ 6faa2f5 (presence and channels removed).
// Proof adds guest connections (M2): each carries the set of proof ids it may hear about,
// refreshed every 5 minutes and whenever sharing changes. Guest connections are never
// reached by user-addressed sends or broadcasts.
import type { ServerEventMap, ServerEventType } from '@opensuite/proof-shared';
import type { WebSocket } from 'ws';

export interface Conn {
  id: string;
  /** The user id, or for guest connections the guest (or anonymous session) id. */
  userId: string;
  sessionId: string | null;
  socket: WebSocket;
  seq: number;
  kind: 'user' | 'guest';
  /** Guest connections: the guest session id and the proofs in scope. */
  guestSessionId?: string;
  guestId?: string | null;
  proofIds?: Set<string>;
}

export class Hub {
  private conns = new Map<string, Conn>();
  private byUser = new Map<string, Set<Conn>>();

  add(conn: Conn) {
    this.conns.set(conn.id, conn);
    if (conn.kind === 'guest') return;
    let set = this.byUser.get(conn.userId);
    if (!set) this.byUser.set(conn.userId, (set = new Set()));
    set.add(conn);
  }

  remove(conn: Conn) {
    if (!this.conns.delete(conn.id)) return;
    if (conn.kind === 'guest') return;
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

  /** Guest connections that may hear about this proof. */
  guestConnsFor(proofId: string) {
    return [...this.conns.values()].filter((c) => c.kind === 'guest' && c.proofIds?.has(proofId));
  }

  guestConns() {
    return [...this.conns.values()].filter((c) => c.kind === 'guest');
  }

  sendTo<K extends ServerEventType>(conn: Conn, type: K, data: ServerEventMap[K]) {
    this.send(conn, type, data);
  }

  /** Close a guest connection whose access ended. */
  dropGuest(conn: Conn, proofId: string | null) {
    this.send(conn, 'access.revoked', { proofId });
    conn.socket.close(4003, 'access ended');
    this.remove(conn);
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
    for (const c of this.conns.values()) if (c.kind === 'user') this.send(c, type, data);
  }

  /** Disconnect all sockets for a session (logout / revoke) or a whole user (deactivation). */
  kick(filter: { sessionId?: string; userId?: string; guestSessionId?: string }) {
    for (const c of [...this.conns.values()]) {
      if (
        (filter.sessionId && c.kind === 'user' && c.sessionId === filter.sessionId) ||
        (filter.userId && c.kind === 'user' && c.userId === filter.userId) ||
        (filter.guestSessionId && c.guestSessionId === filter.guestSessionId)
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
