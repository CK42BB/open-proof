# Architecture

This page explains how OpenProof's code fits together. For scope and the full target architecture (render pipeline, viewer, workflow engine), see [PRD §8](PRD.md#8-architecture).

## Shape

```
Browser (React SPA) ──REST /api/v1──▶ Fastify server ──▶ SQLite or PostgreSQL (Kysely)
        ├────WebSocket /api/v1/ws────▶   (one process)  ──▶ local disk or S3
        └────tus /api/v1/uploads─────▶        │
                                              └── fork ──▶ render workers (one child process
                                                           per job: sharp, resvg, pdf.js)
```

One Node.js process serves the API, the WebSocket gateway and the built web client. The web client uses only the public API, so anything the UI does, a script can do.

## Repository

| Path              | Package                   | Holds                                                                                  |
| ----------------- | ------------------------- | -------------------------------------------------------------------------------------- |
| `apps/server`     | `@opensuite/proof-server` | HTTP API, WebSocket gateway, jobs, CLI                                                 |
| `apps/web`        | `@opensuite/proof-web`    | React 19 + Vite SPA; Zustand stores patched by realtime events                         |
| `packages/shared` | `@opensuite/proof-shared` | Entities, Zod request schemas, realtime event types, **pure permission rules**         |
| `packages/brand`  | `@opensuite/brand`        | Generated from `brand/`: typed corpus, glyphs, `tokens.css`, and `product` identifiers |
| `brand/`          | –                         | The brand corpus (pinned copy), token build and `brand-check`                          |

## Server

- `config.ts`: env-first, Zod-validated, fail-fast. Product variables are read through the brand prefix (`envKey('DATA_DIR')`), so a rename never edits code.
- `app.ts`: builds the Fastify app: security headers and a strict CSP, CSRF check for cookie sessions (`X-Suite-CSRF: 1`), auth resolution, routes, OpenAPI, static web client.
- `lib/route.ts`: every endpoint is declared with `route()`: auth level, token scope, Zod body/query, rate limit and OpenAPI registration in one place. It also enforces the org's 2FA policy.
- `modules/<domain>/`: each module owns its tables; others call its service functions.
  - `auth` (setup, sign-in, invites, TOTP, sessions, OIDC), `users`, `admin` (people, invites, settings, audit);
  - `projects` (projects, members, folders), `proofs` (proofs, versions, originals, renditions), `review` (threads, comments, carry-forward);
  - `uploads`: an in-house tus 1.0 endpoint that hashes while bytes stream in, then finalizes: sniff the type from the bytes, create the proof or next version, move the file into storage, queue the render;
  - `render`: the persisted queue (`render_jobs`, leases, retry once on timeout or crash), the isolated runner (`fork` with a heap cap, a memory watchdog, a timeout and an empty environment) and the renderers;
  - `files`: storage (local disk or S3).
- **Thread placements.** A thread row is one placement of a conversation on a version. Carrying it to a new version adds a ghosted placement that shares the root's comments and status (`root_id`), so a conversation stays one conversation across versions.
- `db/`: Kysely connection (SQLite WAL by default, Postgres via `DATABASE_URL`) and forward-only migrations.
- `realtime/`: an in-memory hub and the `/ws` gateway. Envelope `{type, seq, data}`. `publishToProject` sends project events only to the project's members and the org's admins.
- `jobs/scheduler.ts`: periodic clean-up (expired sessions, abandoned uploads).

## Web viewer

`apps/web/src/viewer/`: a `Stage` owns the viewport (`zoom` in CSS px per page unit, `pan`). It draws into one view-sized canvas:

- `ImageDrawer`: the preview, then Deep Zoom tiles at the level the zoom needs. Tiles are cached as `ImageBitmap`s in an LRU.
- `PdfDrawer`: the server preview at once, then a crisp pdf.js render of only the visible area, 150 ms after the gesture settles.

Annotations are an SVG whose `viewBox` is the visible window in page units, so shapes never re-render while panning. Pins are buttons positioned with CSS custom properties. Geometry is stored normalized ([ADR 0009](adr/0009-normalized-annotation-geometry.md)). The drawing tools are a pure state machine (`tools.ts`) shared by the mouse, touch and the keyboard crosshair.

## Conventions

Inherited from Chat: ULID ids, ISO-8601 UTC text timestamps, 0/1 integer booleans, JSON stored as text, SQL that runs on both databases. Secrets (session tokens, invite codes, recovery codes) are stored as SHA-256 hashes; passwords with scrypt.

## Code shared with Chat

OpenProof doesn't depend on Chat ([ADR 0011](adr/0011-independent-product-repositories.md)). Generic modules were ported and keep a `Ported from Chat <path> @ <commit>` header so changes can travel between the two repositories.
