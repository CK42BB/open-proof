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

Proof, thread, decision and presence events (PRD §8.8) are added in M1 and M2. Each connection receives only events it's authorized to see.

## Client → server

| Type   | Effect                           |
| ------ | -------------------------------- |
| `ping` | Server answers `{"type":"pong"}` |

The server also sends WebSocket pings every 30 s and closes unresponsive connections. Reconnect with backoff.
