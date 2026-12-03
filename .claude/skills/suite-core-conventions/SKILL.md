---
name: suite-core-conventions
description: How to build features in the Open Suite monorepo the way OpenChat (formerly OpenCorpoChat) established - module boundaries, routes with Zod and OpenAPI, pure authorization, realtime events, portable migrations, jobs, core package extraction, tests, licensing and DCO. Use when adding or changing any server module, route, event, migration, job or packages/core-* code in any suite product.
---

# Suite core conventions

Chat (`products/chat`, formerly OpenCorpoChat) is the reference implementation. When unsure, find how Chat does it and do the same. Read the product's `CLAUDE.md` and the path-scoped rules in `.claude/rules/` before starting.

## 1. Feature recipe (end to end)

Do these steps in this order. Each step has a test.

1. **Schema** in `products/<p>/shared/src/schemas.ts`: Zod request and response shapes. Entities in `entities.ts`.
2. **Policy** in `products/<p>/shared/src/permissions.ts`: pure function(s) `canX(actor, resource, context)`. Unit-test every branch, including guest and deactivated users.
3. **Migration** in `products/<p>/server/src/db/migrations/NNNN_*.ts` (Kysely schema builder only). Add the table typings to `db/schema.ts`.
4. **Service** in `modules/<domain>/service.ts`: transaction, writes, returns the entity, then `ctx.hub.publish(...)` the event. Side effects go into `core-jobs` (`ctx.jobs.enqueue('notify', {...})`).
5. **Route** in `modules/<domain>/routes.ts`: register with a `RouteDoc` (summary, tags, schemas) so it lands in OpenAPI. Flow: auth → `schema.parse` → policy → service. Throw `NotFound` when the actor can't see the resource.
6. **Event type** in `shared/src/events.ts`. Document it in `docs/api/realtime.md`. Handle it in the web store reducer.
7. **Web**: API client method (typed from the shared schemas) → Zustand store update → component. Design every state (empty, loading, error, denied, offline).
8. **Tests:**
   - policy: unit;
   - service + route: integration, using the `test/helpers.ts` pattern (in-memory SQLite, real Fastify `inject`);
   - user flow: Playwright e2e.
9. **Docs:** user guide, admin guide or API docs updated; screenshots regenerated if the UI changed.

## 2. Server skeleton (match Chat's shape)

```ts
// SPDX-License-Identifier: AGPL-3.0-only
// modules/proofs/routes.ts
import type { Ctx } from '../../context.js';
import { route } from '@opensuite/core-errors/route'; // RouteDoc registration helper
import { CreateVersionBody, VersionDto } from '@opensuite/proof-shared';
import { canUploadVersion } from '@opensuite/proof-shared/permissions';
import { NotFound, Forbidden } from '@opensuite/core-errors';
import { createVersion, loadProofForActor } from './service.js';

export function registerProofRoutes(ctx: Ctx) {
  route(ctx, {
    method: 'POST',
    url: '/api/v1/proofs/:proofId/versions',
    doc: { summary: 'Add a version from a finished upload', tags: ['proofs'] },
    body: CreateVersionBody,
    response: VersionDto,
    handler: async (req) => {
      const proof = await loadProofForActor(ctx, req.actor, req.params.proofId); // null if invisible
      if (!proof) throw new NotFound();
      if (!canUploadVersion(req.actor, proof.access)) throw new Forbidden(); // visible but not allowed
      return createVersion(ctx, req.actor, proof, req.body);
    },
  });
}
```

- `loadXForActor` helpers apply visibility **in SQL**, never by filtering after fetch.
- Return 404 when the resource is invisible to the actor. Return 403 only when the actor can see it but not act.

## 3. Migrations

- Forward-only; never edit a shipped one; transaction per file; index every FK and every hot-path filter column.
- Portable types: `text` ids (ULID), `text` timestamps (ISO-8601 UTC), `integer` 0/1 booleans, `text` JSON.
- Core tables come from core fragments composed into the product list:
  ```ts
  export const migrations = {
    ...coreAuthMigrations('0001'),
    ...coreJobsMigrations('0002'),
    '0003_proof_initial': m0003,
  };
  ```

## 4. Realtime

- Publish after commit: `ctx.hub.publish({ scope: { proofId }, type: 'thread.created', data })`.
- The hub asks a **predicate** per connection before serializing (`canReceive(actor, event)`), using the same permissions module. Test that a guest socket never receives an internal event.
- The client keeps `lastEventAt` and calls `GET /api/v1/sync?since=` after reconnect. Events aren't replayed over the socket.

## 5. Jobs (`core-jobs`)

- Persisted rows (`jobs` table): `kind`, `payload_json`, `run_after`, `attempts`, `status`, `locked_until`.
- Handlers are idempotent. Retries use exponential backoff (max attempts per kind). Dead jobs are visible in the admin console.
- Periodic jobs (reminders, retention, digests) register with the scheduler. Each run must be safe to run twice.

## 6. Extracting to core (follow SUITE-PLAN §5 exactly)

1. One PR: create `packages/core-<x>` (README with its contract, SPDX headers), `git mv` the code, generalize only for the second consumer, switch Chat, wire the new product.
2. Chat's integration and e2e tests pass **unchanged**. Core gets unit tests.
3. Keep forker extension points (`Storage`, `SearchProvider`, tokens) under the same names. Update `docs/forking.md` paths.
4. Workspace-internal packages: `"private": true`, `"license": "AGPL-3.0-only"`, name `@opensuite/core-<x>`. Add the `@opensuite/` prefix to `INTERNAL_PREFIX` in `scripts/check-licenses.mjs`.

## 7. Config (`core-config`)

```ts
export const ProofEnv = coreEnv(brand.products.proof.envPrefix).extend({
  OPROOF_CONTENT_URL: z.string().url().optional(),
  OPROOF_RENDER_CONCURRENCY: z.coerce.number().int().min(1).optional(),
  // …
});
```

- Read new prefix → legacy prefix (if the product has one) → default. Log deprecations once.
- Fail fast with a readable message naming the variable and an example value.

## 8. Licensing, provenance, commits

- Every new source file starts with `// SPDX-License-Identifier: AGPL-3.0-only`.
- After any dependency change: `pnpm licenses:check` (and `--write` to refresh `THIRD_PARTY_LICENSES.md`). Mention new deps in the PR with their license.
- Commits: `git commit -s` (DCO). Conventional prefix (`feat(proof):`, `fix(core-auth):`, `brand:`, `docs:`).
- Run the `ip-license-auditor` subagent for new deps, parsers, importers or third-party names. Run `a11y-reviewer` for UI.

## 9. Definition of done

Typecheck, lint, unit, integration, e2e, license gate and `brand-check` all green. Docs updated. `docs/suite/STATUS.md` updated. Quality bar in `brand/CLAUDE.brand.md` §7 met.
