# Architecture

This page explains how OpenProof's code fits together. For scope and the full target architecture (render pipeline, viewer, workflow engine), see [PRD §8](PRD.md#8-architecture).

## Shape

```
Browser (React SPA) ──REST /api/v1──▶ Fastify server ──▶ SQLite or PostgreSQL (Kysely)
        └────WebSocket /api/v1/ws────▶   (one process)  ──▶ local disk or S3   (from M1)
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
- `modules/<domain>/`: `auth` (setup, sign-in, invites, TOTP, sessions, OIDC), `users`, `admin` (people, invites, settings, audit). Each module owns its tables; others call its service functions.
- `db/`: Kysely connection (SQLite WAL by default, Postgres via `DATABASE_URL`) and forward-only migrations.
- `realtime/`: an in-memory hub and the `/ws` gateway. Envelope `{type, seq, data}`. Proof-scoped events with per-connection visibility predicates arrive in M1.
- `jobs/scheduler.ts`: periodic clean-up. The persisted job queue for renders arrives in M1.

## Conventions

Inherited from Chat: ULID ids, ISO-8601 UTC text timestamps, 0/1 integer booleans, JSON stored as text, SQL that runs on both databases. Secrets (session tokens, invite codes, recovery codes) are stored as SHA-256 hashes; passwords with scrypt.

## Code shared with Chat

OpenProof doesn't depend on Chat ([ADR 0011](adr/0011-independent-product-repositories.md)). Generic modules were ported and keep a `Ported from Chat <path> @ <commit>` header so changes can travel between the two repositories.
