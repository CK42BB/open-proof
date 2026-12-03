// SPDX-License-Identifier: AGPL-3.0-only
// WebSocket client: connects while signed in, reconnects with backoff, patches the stores.
// Events aren't replayed, so after a reconnect the open views reload what they show (gap-fill).
// Adapted from Chat apps/web/src/lib/realtime.ts @ 6faa2f5.
import type { ServerEvent } from '@opensuite/proof-shared';
import { useDirectory } from './directory';
import { setRenderProgress, useProjects } from './projects';
import { useReview } from './review';
import { useStore } from './store';

let socket: WebSocket | null = null;
let retry = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let wanted = false;
let connectedOnce = false;

type Listener = (ev: ServerEvent) => void;
const listeners = new Set<Listener>();
/** Subscribe to every event (live regions, carry-forward prompts). Returns an unsubscribe. */
export function onEvent(fn: Listener) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

function handle(ev: ServerEvent) {
  const s = useStore.getState();
  const p = useProjects.getState();
  const r = useReview.getState();
  switch (ev.type) {
    case 'user.created':
    case 'user.updated':
      useDirectory.getState().upsert(ev.data.user);
      if (ev.type === 'user.updated' && s.me && ev.data.user.id === s.me.id) void s.refreshMe();
      break;
    case 'settings.updated':
      void s.refreshMe();
      break;
    case 'session.revoked':
      wanted = false;
      useStore.setState({ me: null, settings: null });
      break;
    case 'project.created':
    case 'project.updated':
      p.upsertProject(ev.data.project);
      break;
    case 'project.removed':
      p.removeProject(ev.data.projectId);
      break;
    case 'folder.created':
    case 'folder.updated':
      p.upsertFolder(ev.data.folder);
      break;
    case 'folder.deleted':
      p.removeFolder(ev.data.projectId, ev.data.folderId);
      break;
    case 'proof.created':
    case 'proof.updated':
      p.upsertProof(ev.data.proof);
      r.setProof(ev.data.proof);
      break;
    case 'proof.deleted':
      p.removeProof(ev.data.projectId, ev.data.proofId);
      break;
    case 'version.created':
      r.upsertVersion(ev.data.version);
      break;
    case 'render.progress':
      setRenderProgress(ev.data.versionId, ev.data.progress);
      break;
    case 'render.ready':
    case 'render.failed':
      p.versionChanged(ev.data.version);
      r.upsertVersion(ev.data.version);
      break;
    case 'thread.created':
    case 'thread.updated':
      r.upsertThread(ev.data.thread);
      break;
    case 'thread.deleted':
      r.removeThread(ev.data.threadId);
      break;
    case 'comment.created':
    case 'comment.updated':
      r.upsertComment(ev.data.comment);
      break;
  }
  for (const fn of listeners) fn(ev);
}

function resync() {
  const p = useProjects.getState();
  void p.loadProjects().catch(() => {});
  for (const id of Object.keys(p.proofs)) void p.loadProofs(id).catch(() => {});
  for (const id of Object.keys(p.details)) void p.loadProject(id).catch(() => {});
  void useReview
    .getState()
    .reload()
    .catch(() => {});
}

function open() {
  if (!wanted || socket) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/api/v1/ws`);
  socket = ws;
  ws.onopen = () => {
    retry = 0;
    if (connectedOnce) resync();
    connectedOnce = true;
  };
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
  connectedOnce = false;
  if (timer) clearTimeout(timer);
  socket?.close();
  socket = null;
}
