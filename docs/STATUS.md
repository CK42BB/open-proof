# Status (handoff log)

Every Claude Code session reads this first and updates it last. Newest entries at the top. Keep each entry short and factual.

## Current state

| Stream | Milestone | State                                     |
| ------ | --------- | ----------------------------------------- |
| Proof  | M0        | done locally; CI to confirm on first push |
| Proof  | M1        | not started (unblocked)                   |

## Decisions needed from the owner

- [ ] **Naming clearance gate** (SUITE-PLAN §1.2). All names are working names from `brand/brand.json`.
- [x] **ADR 0011** (one repository per product): drafted from your direction. **Accepted 2026-12-01.**
- [x] **ADRs 0007–0010** (render isolation, codec policy, normalized geometry, guest identity). **Accepted 2026-12-01.**
- [ ] **PRD §17 open questions 1–5.** The PRD's proposed answers are the working defaults.
- [ ] **Brand corpus: dark-mode button contrast.** White text on dark `--brand` (`#7d70ff`) is about 4.0:1, under WCAG AA 4.5:1 for 15 px text. Proposed fix: add `"brand-contrast": "#121019"` to `tokens.color.dark` (dark text on the lighter purple, about 4.6:1). This is a corpus edit, so it waits for you, and it applies to Chat too.
- [ ] **Brand corpus edits made in this copy** (corpus 0.1.0 → 0.1.1): added `products.*.sourceUrl`, added this repo's paths to `legal.nominativeAllowlistPaths`, added `legal.thirdPartyMarks_list` (used by `brand:check`). Merge into the canonical corpus or revert.
- [ ] **"magic" is a banned word**, but the PRD calls guest sign-in links "magic links". The UI will say "sign-in link"; confirm.

## Upstream to Chat

Fixes or gaps found while porting Chat code. Each is a candidate PR to `CK42BB/opencorpochat`:

- `require2fa` is enforced only in Chat's web UI (`App.tsx` `TwoFactorGate`); the API still serves users without 2FA. Proof enforces it in `route()` (`twoFactorExempt` for setup routes).
- Chat's OIDC discovery cache is a single global, not keyed by issuer (harmless with one issuer, wrong in tests or after an issuer change). Proof keys it by issuer.
- Chat has no OIDC integration test. Proof's `modules/auth/oidc.test.ts` (mock IdP with PKCE, audience, nonce, domain and open-redirect checks) can be ported back.
- Form-control borders use `--border-strong` (about 1.5:1), under WCAG 1.4.11's 3:1 for component boundaries. Proof uses `--text-faint`.
- Chat's server only warns when `OCPC_PUBLIC_URL` is missing in production; the suite env convention says it is required.

## Log

### 2026-12-01: ADRs accepted

- **Done:** the owner accepted ADRs 0007–0011. Status lines, the ADR index, PLAN §4 and this page are updated. M1 is unblocked.

### 2026-12-01: M0 foundation

- **Done:** standalone repo layout (ADR 0011) mirroring Chat; pinned brand corpus with generated tokens and `brand:check` in error mode; ported Chat's config (brand-prefixed), db, ids, errors, crypto, `route()`/OpenAPI, settings, audit, sessions, OIDC and realtime hub; auth (setup, password, invites, TOTP with server-side enforcement, sessions, OIDC); admin API and console; setup wizard (PRD B-1 question and sample-project opt-in, stored for M1); app shell (light, dark, compact, 360 px); CLI (`migrate`, `create-admin`, `reset-password`, `doctor`); Dockerfile, compose with Caddy; CI (lint, format, brand, typecheck, tests on SQLite and Postgres, e2e, license gate, Docker build), release signing, governance.
- **Verified locally:** 67 unit and integration tests, including the full OIDC flow against a mock IdP and 100% branch coverage on `permissions.ts`; 6 Playwright e2e tests; lint, format, typecheck, build, `brand:check`, license gate (109 production deps).
- **Not verified locally:** Docker image build (no Docker on the dev machine; the CI `docker` job covers it) and the Postgres suite (CI covers it).
- **Deferred (by plan):** sample project seeding (M1 needs proofs first; the setup answer is stored as `sampleProjectRequested`); keyboard shortcuts overlay (`?`) lands with the first shortcuts in M1; backup, restore and export CLI (M4); `/metrics` (M4).
- **Next:** M1 (Proof core). Load `proof-rendering-pipeline`, `proof-viewer-annotation` and `suite-core-conventions`. ADRs 0007–0010 are accepted.
