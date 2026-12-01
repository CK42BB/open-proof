# OpenProof build plan

This page explains how OpenProof gets built: how the repository is laid out, what it inherits from Chat, and what each milestone delivers. Scope lives in the [PRD](PRD.md). This plan covers the _how_ and the _order_.

|               |                                                                  |
| ------------- | ---------------------------------------------------------------- |
| **Status**    | Active                                                           |
| **Date**      | 2026-12-01                                                       |
| **Repo**      | `github.com/CK42BB/open-proof` (standalone, AGPL-3.0-only)       |
| **Reference** | Chat (`github.com/CK42BB/opencorpochat`, to be renamed OpenChat) |

## 1. Key decision: one repository per product

The suite kit (`SUITE-PLAN.md` D1) proposed a single monorepo. We chose **one independent repository per product** instead ([ADR 0011](adr/0011-independent-product-repositories.md)), because:

- an organization that only needs proofing clones, builds and runs one small repository, with no Chat code;
- each product releases, versions and accepts contributions on its own schedule;
- a fork of one product doesn't inherit the whole suite.

The rest of the suite plan still applies, with these changes:

| Suite plan (monorepo)                   | OpenProof (own repo)                                                                                                                                                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `products/proof/{server,web,shared}`    | `apps/server`, `apps/web`, `packages/shared`: the same layout as Chat, so the two codebases read alike                                                                                                                             |
| `packages/core-*` extracted from Chat   | Core code is **ported** from Chat into the same file paths, each file headed `Ported from Chat <path> @ <commit>`. Fixes go both ways through small PRs. If a third product arrives, we publish real `@opensuite/core-*` packages. |
| `brand/` shared in one repo             | `brand/` is a **pinned copy** of the corpus (`corpusVersion` in `brand.json`). `pnpm brand:check` enforces it. A future `suite-brand` plugin or sync script keeps copies in step.                                                  |
| "Chat full suite still green" (M0 exit) | Not applicable: Chat is untouched. Replaced by "ported modules keep Chat's tests passing in this repo".                                                                                                                            |
| Suite compose (`deploy/suite`)          | Lives in a future suite-deploy repo, or in docs. Each product's own compose stays self-contained.                                                                                                                                  |

## 2. What Proof inherits from Chat

Ported nearly as-is: config loading (env-first, Zod, fail-fast), Kysely on SQLite/Postgres, ULIDs, typed HTTP errors, the `route()` helper with automatic OpenAPI, scrypt passwords, TOTP 2FA, sessions with CSRF header, OIDC with PKCE, invites, API tokens, audit log, the org-settings store, storage (local/S3), the realtime hub and gateway, the CLI shape, the license gate, CI, release signing, Docker layout, governance files and docs structure.

Proof-specific from the start:

- names, env prefix (`OPROOF_`), CLI (`oproof`), cookie and header names all **derive from `brand.json`**, so a rename touches one file;
- the suite CSRF header `X-Suite-CSRF` and webhook headers `X-Suite-Signature`/`X-Suite-Timestamp`;
- design tokens are **generated** from `brand.json` (`pnpm brand:build`), and `brand-check` fails CI on color literals, hard-coded names and banned words.

## 3. Milestones

Each milestone ends with CI green (lint, format, typecheck, unit, integration on SQLite and Postgres, e2e, license gate, brand-check), docs updated, `docs/STATUS.md` updated, and the milestone's exit test passing. One milestone per working session.

| #   | Milestone               | Delivers                                                                                                                                                                                                                                                                                                                                                   | Exit test                                                                                                                                                             |
| --- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0  | Foundation              | Repo scaffold; brand corpus with token build and brand-check; ported config, db, ids, errors, crypto, route/OpenAPI, settings, audit; auth (password, invites, TOTP, sessions, OIDC); setup wizard with "What will you review most?"; app shell; admin users and invites; health endpoints; CLI basics; Dockerfile and compose; CI, release and governance | `oproof` boots; owner signs in with a password and with OIDC (mock IdP in tests); invite → register works; image builds in CI                                         |
| M1  | Proof core              | Projects, folders, proofs, versions; tus uploads with SHA-256; persisted job queue; render worker (child process, limits) with image, SVG, PDF renderers; viewer (tiles, pdf.js, zoom/pan/pages, backgrounds); annotations; threads, replies, resolve, visibility; realtime; carry-forward                                                                 | Two users comment in real time on a 40 MP image and a 30-page PDF; carry-forward across 3 versions; fuzz corpus of 200 malformed files never crashes the main process |
| M2  | Review loop             | Guests, magic links, share links, guest shell with coach; single-stage decisions and decision records; notifications (in-app, email, push); My reviews; compare (side by side, overlay, swipe); Chat webhook posts                                                                                                                                         | A guest on a phone, with no account, comments and approves within 60 s; record shows the version hash; guest-leak suite passes                                        |
| M3  | Media                   | Video and audio with client-side derivatives, frame-accurate comments and ranges, timecode, J/K/L, waveform; PSD and AI; optional ffmpeg proxies; codec error UX                                                                                                                                                                                           | Comments on frames 0, 1 and 1,799 (29.97 DF and 23.976) land on the same frame in Chromium, Firefox and Safari                                                        |
| M4  | Workflow and compliance | Multi-stage workflows and templates, reminders, lock/unlock, on-behalf decisions; approval certificate; search; labels; activity; retention; export; backup/restore; `doctor`                                                                                                                                                                              | Admin checklist passes on a fresh VPS; an export re-imports with identical decision records                                                                           |
| M5  | Integrations and import | Scoped API tokens, webhooks, OpenAPI docs, CLI upload; archive import; Ziflow, Filestage, Frame.io importers with preview, report and undo; Chat slash command                                                                                                                                                                                             | CI script uploads via CLI; importers pass on recorded fixtures; undo restores a clean state                                                                           |
| M6  | Release 1.0             | Sample project and onboarding polish; PWA; accessibility audit; security review; full docs; signed images and SBOM                                                                                                                                                                                                                                         | 3 external testers install from the docs alone; 2-week live pilot with no blocking issues; tag `v1.0.0`                                                               |

## 4. Decisions needed from the owner

- [ ] Naming clearance gate (SUITE-PLAN §1.2). Until then all names are working names from `brand/brand.json`.
- [x] Accept ADRs 0007–0010 (render isolation, codec policy, normalized geometry, guest identity). Accepted 2026-12-01.
- [ ] PRD §17 open questions 1–5. The PRD's proposed answers are the defaults until decided.
- [x] ADR 0011 (independent repositories), drafted from your direction on 2026-12-01. Accepted 2026-12-01.
