// SPDX-License-Identifier: AGPL-3.0-only
// WebSocket client: connects while signed in, reconnects with backoff, patches the store.
import type { ServerEvent } from '@opensuite/proof-shared';
import { useStore } from './store';

let socket: WebSocket | null = null;
let retry = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let wanted = false;

function handle(ev: ServerEvent) {
  const s = useStore.getState();
  switch (ev.type) {
    case 'user.updated':
      if (s.me && ev.data.user.id === s.me.id) void s.refreshMe();
      break;
    case 'settings.updated':
      void s.refreshMe();
      break;
    case 'session.revoked':
      wanted = false;
      useStore.setState({ me: null, settings: null });
      break;
  }
}

function open() {
  if (!wanted || socket) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/api/v1/ws`);
  socket = ws;
  ws.onopen = () => (retry = 0);
  ws.onmessage = (m) => {
    try {
      handle(JSON.parse(String(m.data)) as ServerEvent);
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onclose = () => {
    socket = null;
    if (!wanted) return;
    // Exponential backoff with jitter, capped at 30 s.
    const delay = Math.min(30_000, 500 * 2 ** retry++) * (0.5 + Math.random() / 2);
    timer = setTimeout(open, delay);
  };
}

export function connectRealtime() {
  wanted = true;
  open();
}

export function disconnectRealtime() {
  wanted = false;
  if (timer) clearTimeout(timer);
  socket?.close();
  socket = null;
}
