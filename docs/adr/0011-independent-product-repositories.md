# 11. One independent repository per product

- **Status:** Proposed (owner direction, 2026-12-01)
- **Date:** 2026-12-01
- **Supersedes:** SUITE-PLAN D1 ("one monorepo for the whole suite") for OpenProof

## Context

The suite plan proposed turning the Chat repository into a monorepo that holds every product plus shared `packages/core-*`. The owner chose instead to give each product its own repository (`CK42BB/open-proof`), because people should be able to find, clone, build and run one product without the rest of the suite.

## Decision

- OpenProof lives in its own repository and has **no build-time or runtime dependency on Chat**.
- The layout mirrors Chat (`apps/server`, `apps/web`, `packages/shared`) so the codebases read alike.
- **Shared code is ported, not linked.** Generic modules from Chat (config, db, ids, errors, crypto, route/OpenAPI, sessions, OIDC, realtime hub, settings, audit) are copied into the same paths, each headed `Ported from Chat <path> @ <commit>`. Fixes travel between repos as small PRs, tracked in `docs/STATUS.md` under "Upstream to Chat".
- **The brand corpus is a pinned copy** in `brand/`, versioned by `corpusVersion`. `pnpm brand:build` generates `packages/brand` from it; `pnpm brand:check` enforces it in CI.
- Products integrate only through public contracts (REST, webhooks with the suite signature scheme, OIDC, links), as SUITE-PLAN §6 already required.

## Consequences

- Each product releases, versions and accepts contributions independently. Users install only what they need.
- Duplicated code can drift. Mitigation: port headers, the upstream list, and the same conventions and tests. **Revisit** when a third product starts: at that point, publish real `@opensuite/core-*` packages (and the `suite-brand` plugin) and depend on them.
- Brand changes must be synced across repositories. A sync script that compares `corpusVersion` and the corpus files is a candidate follow-up.
- The suite compose file (Chat + Proof behind one Caddy) moves to its own small repository or to the docs.
