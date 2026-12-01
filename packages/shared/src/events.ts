// SPDX-License-Identifier: AGPL-3.0-only
// Realtime WebSocket protocol. Server → client frames are `ServerEvent`,
// client → server frames are `ClientFrame`. Envelope matches Chat: {type, seq, data}.
// See docs/api/realtime.md. Proof events (proof.*, thread.*, decision.*) arrive in M1/M2.
import type { User } from './entities.js';

export interface ServerEventMap {
  hello: { connectionId: string; serverTime: string; userId: string };
  'user.created': { user: User };
  'user.updated': { user: User };
  'settings.updated': Record<string, never>;
  'session.revoked': Record<string, never>;
}

export type ServerEventType = keyof ServerEventMap;
export type ServerEvent = {
  [K in ServerEventType]: { type: K; seq: number; data: ServerEventMap[K] };
}[ServerEventType];

export type ClientFrame = { type: 'ping' };
