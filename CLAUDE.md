# OpenProof: instructions for Claude Code

Self-hosted, AGPL-3.0 creative review and approval for teams under 200 people. One container, its own database. OpenProof is one product of the Open Suite; each product lives in **its own repository** (ADR 0011) and shares the brand corpus and conventions, not code.

## Always loaded

@brand/CLAUDE.brand.md
@brand/brand.json

Names, identifiers, tokens and voice come from the two files above (a pinned copy of the suite corpus; see `brand.json → corpusVersion`). Never hard-code a product name, env prefix, cookie/header name or color. Import from `@opensuite/brand` (`product`, `brand`, `glyphs`) and use the CSS custom properties in `@opensuite/brand/tokens.css`.

## Start here

1. Read `docs/STATUS.md` (handoff log). End every session by updating it: done, in progress, blocked, next, decisions needed.
2. Scope: `docs/PRD.md`. Build order and repo decisions: `docs/PLAN.md`. Decisions: `docs/adr/`.
3. Do one milestone per session (PLAN §3) and stop at its exit criteria. Don't start the next one unasked.

## Repo map

The skills and rules were written for the suite monorepo. Read their paths through this table:

| Skills/PRD say                       | This repo                                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `products/proof/server`              | `apps/server` (`@opensuite/proof-server`)                                                                              |
| `products/proof/web`                 | `apps/web` (`@opensuite/proof-web`)                                                                                    |
| `products/proof/shared`              | `packages/shared` (`@opensuite/proof-shared`)                                                                          |
| `@opensuite/brand`, `brand/tokens/*` | `packages/brand` (generated from `brand/`)                                                                             |
| `packages/core-*`                    | Ported Chat code in `apps/server/src/{lib,db,modules/auth,...}`, each file headed `Ported from Chat <path> @ <commit>` |
| `docs/suite/STATUS.md`               | `docs/STATUS.md`                                                                                                       |
| `products/proof/docs/PRD.md`         | `docs/PRD.md`                                                                                                          |

## Commands

- `pnpm dev`: server (port from brand) + web (5173) with hot reload.
- `pnpm build` · `pnpm test` · `pnpm typecheck` · `pnpm lint` · `pnpm format:check` · `pnpm e2e` (after `pnpm build`)
- `pnpm brand:build`: regenerate tokens after editing `brand/brand.json`. `pnpm brand:check`: brand lint (CI, error mode).
- `pnpm licenses:check`: AGPL compatibility gate. Run it after **any** dependency change.
- `pnpm cli <command>`: the admin CLI (`migrate`, `create-admin`, `reset-password`, `doctor`).
- Postgres tests: `DATABASE_URL=postgres://… pnpm --filter @opensuite/proof-server test`.

## Non-negotiables

1. **The API is the product.** The web client uses only the public REST + WebSocket API. Every route uses `route()` (`apps/server/src/lib/route.ts`) with Zod schemas from `packages/shared`, so it appears in OpenAPI.
2. **Authorization is pure functions** in `packages/shared/src/permissions.ts`, at 100% branch coverage (CI enforces it). Return 404, not 403, when existence would leak.
3. **Module boundaries:** `apps/server/src/modules/<domain>/` owns its routes, service and tables. Other modules call its service functions.
4. **Migrations are forward-only**, never edited after release, portable across SQLite and Postgres (Kysely schema builder).
5. **Every dependency passes the license gate.** Every source file has `SPDX-License-Identifier: AGPL-3.0-only`. Every commit is signed off (`git commit -s`).
6. **No outbound network calls** unless an admin configured them.
7. Meet the quality bar in `brand/CLAUDE.brand.md` §7 before calling anything done.

## Working protocol

- When a decision isn't covered by the PRD, the plan or the brand corpus, write a short ADR draft in `docs/adr/` and flag it in `docs/STATUS.md`. Don't invent policy silently.
- Before a PR that adds a dependency, a file parser, an importer or third-party names, run the `ip-license-auditor` subagent. For any web UI change, run `a11y-reviewer`.
- Code ported from Chat keeps its `Ported from Chat … @ <commit>` header. When you fix a bug in ported code, note it in `docs/STATUS.md` under "Upstream to Chat".
- Never read or commit `local.env` (local secrets).

## Skills

- `suite-brand`, `suite-core-conventions`, `suite-onboarding-ux`: suite-wide.
- `proof-*`: one per Proof subsystem. `docs/PLAN.md` §3 and PRD §14 say which milestone uses which.
