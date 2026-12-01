# Development

This page gets you from a clone to a running dev setup, and shows how to add a feature the way the codebase expects.

## Run it

```sh
pnpm install
pnpm dev
```

- Web: http://localhost:5173 (Vite proxies `/api` and the WebSocket to the server).
- API: http://localhost:8081. Data lives in `apps/server/data/`; delete it to start over.

Node 22.12 or later and pnpm 10 are required (`corepack enable`).

## Checks

| Command               | Runs                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `pnpm test`           | Unit and integration tests (Vitest), brand script tests, 100% branch coverage on permissions          |
| `pnpm e2e`            | Playwright, against the built app (`pnpm build` first; once: `pnpm exec playwright install chromium`) |
| `pnpm typecheck`      | TypeScript, every package                                                                             |
| `pnpm lint`           | ESLint                                                                                                |
| `pnpm format:check`   | Prettier                                                                                              |
| `pnpm brand:check`    | Stale tokens, color literals, hard-coded names and env prefixes, banned words, status contrast        |
| `pnpm licenses:check` | AGPL compatibility of every production dependency                                                     |

CI runs all of them, plus the server tests on PostgreSQL and a Docker build.

## Add a feature

Follow the recipe in `.claude/skills/suite-core-conventions/SKILL.md`. In short:

1. **Schema** in `packages/shared/src/schemas.ts`, entity types in `entities.ts`.
2. **Policy** in `packages/shared/src/permissions.ts` as a pure function. Test every branch; coverage below 100% fails CI.
3. **Migration** in `apps/server/src/db/migrations/NNNN_name.ts` (Kysely schema builder only), registered in `db/index.ts`, typed in `db/schema.ts`.
4. **Service and routes** in `apps/server/src/modules/<domain>/`. Declare routes with `route()`. Return 404, not 403, when the caller can't see the resource.
5. **Realtime event** in `packages/shared/src/events.ts`, documented in `docs/api/realtime.md`.
6. **Web:** call the API through `lib/api.ts`, keep state in a Zustand store, route every string through `t()`, and design the empty, loading, error and denied states.
7. **Tests** at the right layer: policy (unit), routes (integration with `test/helpers.ts`), flows (Playwright).
8. **Docs** in the same PR.

## Tests

`apps/server/src/test/helpers.ts` starts a real app on a temporary data directory and drives it with Fastify `inject`. Each `Client` has its own IP address, so rate limits behave as in production. With `DATABASE_URL` set, every test server gets a fresh Postgres database.

## Brand

Never type a product name, env prefix, cookie or header name: import `product` from `@opensuite/brand`. Never type a color: use a CSS custom property from `tokens.css`. To change a token, edit `brand/brand.json` and run `pnpm brand:build` (owner approval needed; see `brand/CLAUDE.brand.md`).
