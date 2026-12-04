# Realtime events

This page documents the WebSocket protocol, so clients can react to changes without polling.

Connect to `wss://<your domain>/api/v1/ws` with a session cookie (or `?token=<api token>`). Frames are JSON.

## Server → client

Envelope: `{ "type": string, "seq": number, "data": object }`. `seq` increases by one per connection.

| Type               | `data`                                 | When                                                          |
| ------------------ | -------------------------------------- | ------------------------------------------------------------- |
| `hello`            | `{ connectionId, serverTime, userId }` | Right after connecting                                        |
| `user.created`     | `{ user }`                             | Someone joined the organization                               |
| `user.updated`     | `{ user }`                             | Profile, role or status changed                               |
| `settings.updated` | `{}`                                   | Organization settings changed; refetch `/me`                  |
| `session.revoked`  | `{}`                                   | This session was signed out; the socket closes with code 4001 |

### Projects, proofs and comments

Each of these goes only to people who can see the project: its members and the organization's active owners and admins. Guests (M2) get a narrower stream.

| Type               | `data`                                    | When                                                                                                                                   |
| ------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `project.created`  | `{ project }`                             | A project was created (without `myRole`; keep the role you already know)                                                               |
| `project.updated`  | `{ project }`                             | Renamed, archived, unarchived, or members changed                                                                                      |
| `project.removed`  | `{ projectId }`                           | The project was deleted, or you were removed from it                                                                                   |
| `folder.created`   | `{ folder }`                              | A folder was added                                                                                                                     |
| `folder.updated`   | `{ folder }`                              | Renamed, moved or reordered                                                                                                            |
| `folder.deleted`   | `{ folderId, projectId }`                 | Deleted; its proofs moved to the top level                                                                                             |
| `proof.created`    | `{ proof }`                               | An upload created a proof                                                                                                              |
| `proof.updated`    | `{ proof }`                               | Renamed, moved, new current version, or its version finished preparing                                                                 |
| `proof.deleted`    | `{ proofId, projectId }`                  | Deleted                                                                                                                                |
| `version.created`  | `{ version }`                             | A new version was uploaded (it starts `queued`)                                                                                        |
| `render.progress`  | `{ versionId, proofId, progress, stage }` | Preparation progress, 0–1, at most twice a second. `stage: "needs_client"`: a video or audio version waits for a browser to prepare it |
| `render.ready`     | `{ version }`                             | Previews, tiles and text are ready                                                                                                     |
| `render.failed`    | `{ version }`                             | Preparation failed; `version.renderError.code` says why                                                                                |
| `thread.created`   | `{ thread }`                              | A thread was started, or carried to a new version (`carriedFromId` set)                                                                |
| `thread.updated`   | `{ thread }`                              | Resolved, reopened, moved, recolored or visibility changed (every placement)                                                           |
| `thread.deleted`   | `{ threadId, proofId, versionId }`        | A carried placement was left behind on the earlier version                                                                             |
| `comment.created`  | `{ comment, proofId }`                    | A reply. `comment.threadId` is the conversation's root thread id                                                                       |
| `comment.updated`  | `{ comment, proofId }`                    | Edited, or deleted (then `deletedAt` is set and `body` is empty)                                                                       |
| `review.updated`   | `{ review }`                              | The review changed: stage, participants, decisions, lock. Built for you                                                                |
| `decision.created` | `{ decision }`                            | Someone decided. Guests receive only their own decisions                                                                               |
| `notification`     | `{ notification }`                        | A new notification for you (internal people only)                                                                                      |
| `access.revoked`   | `{ proofId }`                             | Guests: access to that proof (or, with `null`, everything) ended                                                                       |

### Guests

A guest session can open the socket too (the guest cookie authenticates it). Guest connections get only events about proofs in their scope, never internal threads or their comments, and payloads built for guests (counts include only everyone-visible threads; review state lists only people visible to guests). When a thread a guest could see becomes internal, the guest gets `thread.deleted` for it. The scope is checked again every 5 minutes and immediately when a link is turned off or the guest is removed; the server then sends `access.revoked` and closes the connection if nothing is left. `hello.principal` is `user` or `guest`.

A conversation can sit on several versions (carry-forward). Each placement is a thread with its own `id`, `number` and position; they share `rootId`, comments and status. Apply `comment.*` to every thread whose `rootId` equals `comment.threadId`.

### Missed events

Events aren't replayed. After a reconnect, reload what you're showing (`GET /projects`, `/projects/:id/proofs`, `/versions/:id/threads`, `/proofs/:id/review`, `/notifications`).

## Client → server

| Type   | Effect                           |
| ------ | -------------------------------- |
| `ping` | Server answers `{"type":"pong"}` |

The server also sends WebSocket pings every 30 s and closes unresponsive connections. Reconnect with backoff.
