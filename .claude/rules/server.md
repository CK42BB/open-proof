---
paths:
  - 'apps/server/**/*.ts'
  - 'packages/shared/**/*.ts'
---

# Server rules

- Request lifecycle: auth hook → Zod-validate input (schema from the product's `shared`) → `permissions.ts` check → service in a DB transaction → publish realtime event → queue side effects (push, email, webhooks, renders) to `core-jobs`. Never do slow work inside the HTTP response.
- Errors: throw the typed errors from `core-errors`. Never leak stack traces or whether a hidden resource exists (404 over 403).
- IDs are ULIDs (`core-ids`); timestamps are ISO-8601 UTC text; booleans are 0/1 integers; JSON is stored as text (portable SQLite/Postgres).
- Every new route is registered with its `RouteDoc` so it appears in OpenAPI. Every new realtime event type is added to the product's `shared/src/events.ts` and documented in `docs/api/realtime.md`.
- Outbound HTTP goes only through `safe-fetch` (SSRF-guarded, size and time limited), and only to hosts an admin configured.
- Rate-limit anything that sends email, accepts uploads or verifies secrets (magic links, share-link passwords, TOTP).
- Logs are structured JSON. Never log tokens, magic-link codes, share passwords, cookie values or file contents.
