# Status (handoff log)

Every Claude Code session reads this first and updates it last. Newest entries at the top. Keep each entry short and factual.

## Current state

| Stream | Milestone | State                                |
| ------ | --------- | ------------------------------------ |
| Proof  | M0        | done (CI green)                      |
| Proof  | M1        | done locally; PR open, CI to confirm |
| Proof  | M2        | not started                          |

## Decisions needed from the owner

- [ ] **Naming clearance gate** (SUITE-PLAN §1.2). All names are working names from `brand/brand.json`.
- [x] **ADR 0011** (one repository per product): drafted from your direction. **Accepted 2026-12-01.**
- [x] **ADRs 0007–0010** (render isolation, codec policy, normalized geometry, guest identity). **Accepted 2026-12-01.**
- [ ] **PRD §17 open questions 1–5.** The PRD's proposed answers are the working defaults.
- [ ] **Brand corpus: dark-mode button contrast.** White text on dark `--brand` (`#7d70ff`) is about 4.0:1, under WCAG AA 4.5:1 for 15 px text. Proposed fix: add `"brand-contrast": "#121019"` to `tokens.color.dark` (dark text on the lighter purple, about 4.6:1). This is a corpus edit, so it waits for you, and it applies to Chat too.
- [ ] **Brand corpus edits made in this copy** (corpus 0.1.0 → 0.1.1): added `products.*.sourceUrl`, added this repo's paths to `legal.nominativeAllowlistPaths`, added `legal.thirdPartyMarks_list` (used by `brand:check`). Merge into the canonical corpus or revert.
- [ ] **Sample project** (setup wizard opt-in, stored since M0): seeding it is scheduled with onboarding polish in M6. Say if you want it sooner.
- [ ] **"magic" is a banned word**, but the PRD calls guest sign-in links "magic links". The UI will say "sign-in link"; confirm.

## Upstream to Chat

Fixes or gaps found while porting Chat code. Each is a candidate PR to `CK42BB/opencorpochat`:

- `require2fa` is enforced only in Chat's web UI (`App.tsx` `TwoFactorGate`); the API still serves users without 2FA. Proof enforces it in `route()` (`twoFactorExempt` for setup routes).
- Chat's OIDC discovery cache is a single global, not keyed by issuer (harmless with one issuer, wrong in tests or after an issuer change). Proof keys it by issuer.
- Chat has no OIDC integration test. Proof's `modules/auth/oidc.test.ts` (mock IdP with PKCE, audience, nonce, domain and open-redirect checks) can be ported back.
- Form-control borders use `--border-strong` (about 1.5:1), under WCAG 1.4.11's 3:1 for component boundaries. Proof uses `--text-faint`.
- Chat's server only warns when `OCPC_PUBLIC_URL` is missing in production; the suite env convention says it is required.
- Chat's `scripts/check-licenses.mjs` writes "OpenCorpoChat" into THIRD_PARTY_LICENSES.md; Proof reads the name from `brand.json` and supports reviewed, version-pinned license overrides (`REVIEWED`).
- Check Chat's `.dockerignore` for `local.env`: Proof's didn't exclude it, so a local `docker build` would have copied the GitHub token into the build stage (CI builds from a clean checkout and were never affected). Fixed here.

## Log

### 2026-12-02: demo, screenshots and product pages (follow-up to M1)

- **Done:** `oproof seed-demo` (Harrow & Pine Studio: 5 people, 3 projects, 6 proofs, comments of every kind, an internal note, a resolved thread, a poster on v2 with carried comments; all artwork original, generated from SVG at run time; integration-tested). `pnpm screenshots` (10 screens: projects, project, viewer, versions, zoom, PDF, keyboard, admin, dark, mobile) and `pnpm marketing` (hero and social preview rendered from the screenshots with CSS only; no generated art and no API keys). README rewritten to match Chat's (hero, features table, screenshot grid, 60-second demo), new `docs/features.md` and `docs/user-guide.md`. Node engine raised to 22.13 (pdf.js 6 requires it).
- **Owner action:** upload `docs/images/marketing/social-preview.png` as the repository's social preview (GitHub → Settings → Social preview; the API doesn't support it).

### 2026-12-02: M1 proof core

- **Done:** projects (members with manager/contributor/viewer roles, nested folders, archive, delete); proofs with immutable version stacks; resumable tus uploads (in-house endpoint sharing session auth, CSRF and rate limits; SHA-256 while streaming; duplicate warning); type sniffing from magic bytes; persisted render queue with leases and one retry for timeouts and crashes; isolated child-process workers (heap cap, RSS watchdog, timeout, empty env) with image (sharp: preview, thumbnail, Deep Zoom tiles, ICC/colour info), SVG (resvg, sanitized) and PDF/.ai (pdf.js: page sizes with /Rotate, thumbnails, previews, text layers) renderers; authorized rendition and Range-enabled original downloads with sandbox CSP; threads as placements of a conversation (pin, rect, ellipse, arrow, freehand, PDF text highlight, general), replies, edit history, tombstones, resolve/reopen, everyone/internal visibility; automatic ghosted carry-forward with a confirm/resolve/leave sheet and "position may have changed" flags; project-scoped realtime fan-out; `oproof render --rebuild`; renderer self-tests in `doctor`. Web: projects home, project page (drag-drop, paste, upload tray with pause/resume), viewer (Deep Zoom canvas, pdf.js vector pages rendered for the visible area only, minimap, backgrounds, page strip, tools, keyboard crosshair, comments panel, info panel, shortcuts overlay with an off switch), 360 px layout.
- **Verified locally:** 102 server tests on SQLite and on PostgreSQL 17 (local throwaway cluster); 41 shared tests (100% branch coverage on permissions); 16 web tests; 9 brand-script tests; fuzz 200 cases (CI) and 600 with another seed, never crashing, no stuck jobs, no temp leaks; 13 Playwright tests including the exit criteria (two browsers commenting in real time on a 40 MP image and a 30-page PDF; carry-forward across three versions; pins on the same spot at 50/100/400%; keyboard-only placement; 360 px). License gate (142 deps), brand-check, lint, format, typecheck. An IP/license review (PASS WITH FIXES, fixed: NOTICE native-library entries, licenses shipped in the image) and an accessibility review (BLOCK → fixed: mobile sheet no longer covers tools/composer, focus returns after post/resolve/cancel, pin rings and non-colour state glyphs, tab widget, announcements, 44 px touch targets, shortcut off switch).
- **Not in M1 (by plan or deferred, with reasons):** container render mode (`OPROOF_RENDER_MODE=container`, separate no-network renderer service) moves to M4 with the other ops work; child processes give the isolation for now. PSD/PSB, video, audio → M3. Compare → M2 per PLAN. BMP isn't decoded by the bundled libvips (rejected with guidance). Animated GIF/WebP show the first frame (P0 F-1 says "plays natively with frame-step": M3 with the media player). Multi-page TIFF is reviewed page by page. Reactions, attachments, @mentions and markdown (A-3) arrive with notifications in M2; comments are plain text for now. Text-highlight comments need a pointer (keyboard users place a pin; noted in the ? overlay). Server-to-client gap-fill is "reload on reconnect" rather than `GET /sync?since=`.
- **Next:** M2 (review loop: guests, sign-in links, share links, decisions, notifications, compare). Then the requested follow-ups: product screenshots and README parity with Chat; the OpenCorpoChat → OpenChat rename across Chat's code, GitHub page and public references.

### 2026-12-01: ADRs accepted

- **Done:** the owner accepted ADRs 0007–0011. Status lines, the ADR index, PLAN §4 and this page are updated. M1 is unblocked.

### 2026-12-01: M0 foundation

- **Done:** standalone repo layout (ADR 0011) mirroring Chat; pinned brand corpus with generated tokens and `brand:check` in error mode; ported Chat's config (brand-prefixed), db, ids, errors, crypto, `route()`/OpenAPI, settings, audit, sessions, OIDC and realtime hub; auth (setup, password, invites, TOTP with server-side enforcement, sessions, OIDC); admin API and console; setup wizard (PRD B-1 question and sample-project opt-in, stored for M1); app shell (light, dark, compact, 360 px); CLI (`migrate`, `create-admin`, `reset-password`, `doctor`); Dockerfile, compose with Caddy; CI (lint, format, brand, typecheck, tests on SQLite and Postgres, e2e, license gate, Docker build), release signing, governance.
- **Verified locally:** 67 unit and integration tests, including the full OIDC flow against a mock IdP and 100% branch coverage on `permissions.ts`; 6 Playwright e2e tests; lint, format, typecheck, build, `brand:check`, license gate (109 production deps).
- **Not verified locally:** Docker image build (no Docker on the dev machine; the CI `docker` job covers it) and the Postgres suite (CI covers it).
- **Deferred (by plan):** sample project seeding (M1 needs proofs first; the setup answer is stored as `sampleProjectRequested`); keyboard shortcuts overlay (`?`) lands with the first shortcuts in M1; backup, restore and export CLI (M4); `/metrics` (M4).
- **Next:** M1 (Proof core). Load `proof-rendering-pipeline`, `proof-viewer-annotation` and `suite-core-conventions`. ADRs 0007–0010 are accepted.
