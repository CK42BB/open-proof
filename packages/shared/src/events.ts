// SPDX-License-Identifier: AGPL-3.0-only
// Realtime WebSocket protocol. Server → client frames are `ServerEvent`,
// client → server frames are `ClientFrame`. Envelope matches Chat: {type, seq, data}.
// See docs/api/realtime.md. Decision and guest events arrive in M2.
import type { Comment, Folder, Project, Proof, Thread, User, Version } from './entities.js';

export interface ServerEventMap {
  hello: { connectionId: string; serverTime: string; userId: string };
  'user.created': { user: User };
  'user.updated': { user: User };
  'settings.updated': Record<string, never>;
  'session.revoked': Record<string, never>;
  // Proof domain. Every event below is sent only to people who can see the project.
  'project.created': { project: Omit<Project, 'myRole'> };
  'project.updated': { project: Omit<Project, 'myRole'> };
  /** Sent when the project is deleted, or when the receiver lost access to it. */
  'project.removed': { projectId: string };
  'folder.created': { folder: Folder };
  'folder.updated': { folder: Folder };
  'folder.deleted': { folderId: string; projectId: string };
  'proof.created': { proof: Proof };
  'proof.updated': { proof: Proof };
  'proof.deleted': { proofId: string; projectId: string };
  'version.created': { version: Version };
  'render.progress': { versionId: string; proofId: string; progress: number; stage: string };
  'render.ready': { version: Version };
  'render.failed': { version: Version };
  'thread.created': { thread: Thread };
  'thread.updated': { thread: Thread };
  'thread.deleted': { threadId: string; proofId: string; versionId: string };
  'comment.created': { comment: Comment; proofId: string };
  'comment.updated': { comment: Comment; proofId: string };
}

export type ServerEventType = keyof ServerEventMap;
export type ServerEvent = {
  [K in ServerEventType]: { type: K; seq: number; data: ServerEventMap[K] };
}[ServerEventType];

export type ClientFrame = { type: 'ping' };
