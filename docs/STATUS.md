# Status (handoff log)

Every Claude Code session reads this first and updates it last. Newest entries at the top. Keep each entry short and factual.

## Current state

| Stream | Milestone | State                                |
| ------ | --------- | ------------------------------------ |
| Proof  | M0        | done (CI green)                      |
| Proof  | M1        | done (CI green, merged 2026-12-03)   |
| Proof  | M2        | done locally; PR open, CI to confirm |
| Proof  | M3        | not started                          |

## Decisions needed from the owner

- [ ] **Naming clearance gate** (SUITE-PLAN §1.2). All names are working names from `brand/brand.json`.
- [x] **ADR 0011** (one repository per product): drafted from your direction. **Accepted 2026-12-01.**
- [x] **ADRs 0007–0010** (render isolation, codec policy, normalized geometry, guest identity). **Accepted 2026-12-01.**
- [ ] **PRD §17 open questions 1–5.** The PRD's proposed answers are the working defaults.
- [ ] **Brand corpus: dark-mode button contrast.** White text on dark `--brand` (`#7d70ff`) is about 4.0:1, under WCAG AA 4.5:1 for 15 px text. Proposed fix: add `"brand-contrast": "#121019"` to `tokens.color.dark` (dark text on the lighter purple, about 4.6:1). This is a corpus edit, so it waits for you, and it applies to Chat too.
- [ ] **Brand corpus edits made in this copy** (corpus 0.1.0 → 0.1.1): added `products.*.sourceUrl`, added this repo's paths to `legal.nominativeAllowlistPaths`, added `legal.thirdPartyMarks_list` (used by `brand:check`). Merge into the canonical corpus or revert.
- [ ] **Sample project** (setup wizard opt-in, stored since M0): seeding it is scheduled with onboarding polish in M6. Say if you want it sooner.
- [ ] **ADR 0012 (review-loop policies), proposed in M2.** Nine choices the PRD doesn't settle, all implemented and easy to change. The two with most effect: a new version reopens an approved review, and guests whose links were copied by staff (no email configured) must confirm their email by code before deciding. Also: Web Push is off until the operator sets `OPROOF_WEB_PUSH=true`, and the OpenChat webhook refuses private addresses unless the operator lists the host.
- [ ] **"magic" is a banned word**, but the PRD calls guest sign-in links "magic links". The UI will say "sign-in link"; confirm.

## Upstream to Chat

Fixes or gaps found while porting Chat code. Each is a candidate PR to `CK42BB/open-chat`:

- `require2fa` is enforced only in Chat's web UI (`App.tsx` `TwoFactorGate`); the API still serves users without 2FA. Proof enforces it in `route()` (`twoFactorExempt` for setup routes).
- Chat's OIDC discovery cache is a single global, not keyed by issuer (harmless with one issuer, wrong in tests or after an issuer change). Proof keys it by issuer.
- Chat has no OIDC integration test. Proof's `modules/auth/oidc.test.ts` (mock IdP with PKCE, audience, nonce, domain and open-redirect checks) can be ported back.
- Form-control borders use `--border-strong` (about 1.5:1), under WCAG 1.4.11's 3:1 for component boundaries. Proof uses `--text-faint`.
- Chat's server only warns when `OCPC_PUBLIC_URL` is missing in production; the suite env convention says it is required.
- Chat's `scripts/check-licenses.mjs` writes "OpenCorpoChat" into THIRD_PARTY_LICENSES.md; Proof reads the name from `brand.json` and supports reviewed, version-pinned license overrides (`REVIEWED`).
- Chat's integration test `socket()` helper attaches its message listener after `injectWS` resolves, so a server that sends `hello` before that can lose it. Proof's helper listens from `onInit`.
- Chat posts outgoing and slash-command webhooks with plain `fetch` (`postJson`), without the private-address guard its link previews use. Proof's `lib/safe-fetch.ts` adds `safePostJson` with an operator allowlist for private hosts.
- Chat generates VAPID keys and enables Web Push with no operator switch; Proof keeps it off until `OPROOF_WEB_PUSH=true` (outbound calls only when an admin configured them).
- Check Chat's `.dockerignore` for `local.env`: Proof's didn't exclude it, so a local `docker build` would have copied the GitHub token into the build stage (CI builds from a clean checkout and were never affected). Fixed here.

## Log

### 2026-12-03: M2 review loop

- **Done:**
  - **Guests** as a separate principal (ADR 0010): single-use sign-in links in the URL fragment, guest sessions (30 days sliding, 90 max), 6-digit email codes for share-link identity and step-up after 24 h, "Not you?", request access. Routes opt in with `route({ guests: true })`; everything else answers 401 to guests.
  - **Access:** one grant per proof for every caller (`proofs/access.ts`) decided by pure rules (`permissions.ts`, 100% branch coverage); visibility applied in SQL; 404 for anything hidden; internal reviewers who aren't project members.
  - **Share links** for proofs and folders: hashed and encrypted tokens, password (rate limited per link and IP), expiry, immediate revocation (open sockets too), access log.
  - **Reviews:** the pure workflow machine (`shared/workflow.ts`, property-tested with fast-check, 100% coverage) runs single-stage reviews with all / any / decision maker / quorum rules; send for review, participants, decisions with the open-comments guard, an append-only decision record (version SHA-256, snapshots, IP, open-comment count; only `supersede()` updates it, enforced by a test), restart on new versions, locks and unlock.
  - **Notifications:** in-app bell, email (immediate for review requests and mentions, digest otherwise, quiet hours; guests get a fresh sign-in link in each email), Web Push (operator opt-in), follows, mentions, My reviews. `SMTP_URL=outbox:` for development and tests.
  - **OpenChat** posts per project (org admins; encrypted URL; SSRF-guarded with an operator allowlist).
  - **Realtime** per receiver: guest sockets carry their scope (re-checked every 5 min and on change) and never get internal events or ids.
  - **Web:** guest entry pages, guest coach, decision bar, review panel with the record, send-for-review sheet, share dialog (proofs and folders), compare (side by side, overlay, swipe), notifications bell, My reviews, notification settings, status chips, Chat connection. The viewer acts on capabilities from the server, so staff and guests share it.
- **Verified locally:** 135 server tests on SQLite and on PostgreSQL 17 (incl. 24 review-loop tests and the **guest-leak suite**: every GET endpoint crawled as six kinds of guest with every known id, realtime, forbidden mutations, and 404 timing for hidden vs missing); 97 shared tests (100% coverage on permissions and workflow); web unit tests; 18 Playwright tests including the **M2 exit test** (a guest on a 390×844 phone opens the emailed link, follows the tips, comments and approves through the guard in under 60 s; the record shows the version SHA-256), new version, compare and a password share link. Lint, format, typecheck, brand-check, license gate (158 deps).
- **Reviews:** IP/license (PASS WITH FIXES, fixed: Chat webhook through an SSRF guard with an operator allowlist; Web Push behind an operator switch). Accessibility (BLOCK, fixed: names for controls whose text hides on phones; a cancelled identity sheet no longer leaves a comment stuck; the compare swipe slider is exposed to screen readers; one persistent live region; decision and status announcements; focus after deciding and removing; an APG combobox for reviewers; guest identity reachable on phones; notification text contrast; coach Esc, focus return and repositioning; confirmations for turning off links, removing reviewers and disconnecting Chat; list formatting through `Intl.ListFormat`).
- **Found while regenerating screenshots:** with two Deep Zoom images side by side, the tile cache (300 bitmaps) thrashed: each pane's tiles evicted the other's and both redrew forever, freezing the tab. Each drawer now stays within a third of the cache (dropping the prefetch ring, then a level) and redraws at most once a frame. Compare also refits when its pane changes size (switching to swipe used to leave the image in the left half). The demo now seeds a review in progress, and the screenshots include the review panel, compare and a guest on a phone.
- **Not in M2 (deferred, with reasons):** multi-stage workflows, templates, reminders, on-behalf decisions and the approval certificate are M4 (P1, the machine already handles stages). Reactions and comment attachments → with M3/M4 polish. S-5 (hide internal identities as "Agency team"), watermarks (S-6), guest "My data" export and admin erase (S-8) are P1 → M4. Difference view and PDF text diff (X-3, X-4, P1) → M3. Reply-by-email (P2). Pinch zoom in Compare (buttons and keys work).
- **Next:** M3 (media: video and audio review, PSD/AI, codec errors).

### 2026-12-02: demo, screenshots and product pages (follow-up to M1)

- **Done:** `oproof seed-demo` (Harrow & Pine Studio: 5 people, 3 projects, 6 proofs, comments of every kind, an internal note, a resolved thread, a poster on v2 with carried comments; all artwork original, generated from SVG at run time; integration-tested). `pnpm screenshots` (10 screens: projects, project, viewer, versions, zoom, PDF, keyboard, admin, dark, mobile) and `pnpm marketing` (hero and social preview rendered from the screenshots with CSS only; no generated art and no API keys). README rewritten to match Chat's (hero, features table, screenshot grid, 60-second demo), new `docs/features.md` and `docs/user-guide.md`. Node engine raised to 22.13 (pdf.js 6 requires it).
- **Owner action:** upload `docs/images/marketing/social-preview.png` as the repository's social preview (GitHub → Settings → Social preview; the API doesn't support it).

### 2026-12-02: M1 proof core

- **Done:** projects (members with manager/contributor/viewer roles, nested folders, archive, delete); proofs with immutable version stacks; resumable tus uploads (in-house endpoint sharing session auth, CSRF and rate limits; SHA-256 while streaming; duplicate warning); type sniffing from magic bytes; persisted render queue with leases and one retry for timeouts and crashes; isolated child-process workers (heap cap, RSS watchdog, timeout, empty env) with image (sharp: preview, thumbnail, Deep Zoom tiles, ICC/colour info), SVG (resvg, sanitized) and PDF/.ai (pdf.js: page sizes with /Rotate, thumbnails, previews, text layers) renderers; authorized rendition and Range-enabled original downloads with sandbox CSP; threads as placements of a conversation (pin, rect, ellipse, arrow, freehand, PDF text highlight, general), replies, edit history, tombstones, resolve/reopen, everyone/internal visibility; automatic ghosted carry-forward with a confirm/resolve/leave sheet and "position may have changed" flags; project-scoped realtime fan-out; `oproof render --rebuild`; renderer self-tests in `doctor`. Web: projects home, project page (drag-drop, paste, upload tray with pause/resume), viewer (Deep Zoom canvas, pdf.js vector pages rendered for the visible area only, minimap, backgrounds, page strip, tools, keyboard crosshair, comments panel, info panel, shortcuts overlay with an off switch), 360 px layout.
- **Verified locally:** 102 server tests on SQLite and on PostgreSQL 17 (local throwaway cluster); 41 shared tests (100% branch coverage on permissions); 16 web tests; 9 brand-script tests; fuzz 200 cases (CI) and 600 with another seed, never crashing, no stuck jobs, no temp leaks; 13 Playwright tests including the exit criteria (two browsers commenting in real time on a 40 MP image and a 30-page PDF; carry-forward across three versions; pins on the same spot at 50/100/400%; keyboard-only placement; 360 px). License gate (142 deps), brand-check, lint, format, typecheck. An IP/license review (PASS WITH FIXES, fixed: NOTICE native-library entries, licenses shipped in the image) and an accessibility review (BLOCK → fixed: mobile sheet no longer covers tools/composer, focus returns after post/resolve/cancel, pin rings and non-colour state glyphs, tab widget, announcements, 44 px touch targets, shortcut off switch).
- **Not in M1 (by plan or deferred, with reasons):** container render mode (`OPROOF_RENDER_MODE=container`, separate no-network renderer service) moves to M4 with the other ops work; child processes give the isolation for now. PSD/PSB, video, audio → M3. Compare → M2 per PLAN. BMP isn't decoded by the bundled libvips (rejected with guidance). Animated GIF/WebP show the first frame (P0 F-1 says "plays natively with frame-step": M3 with the media player). Multi-page TIFF is reviewed page by page. Reactions, attachments, @mentions and markdown (A-3) arrive with notifications in M2; comments are plain text for now. Text-highlight comments need a pointer (keyboard users place a pin; noted in the ? overlay). Server-to-client gap-fill is "reload on reconnect" rather than `GET /sync?since=`.
- **Next:** M2 (review loop: guests, sign-in links, share links, decisions, notifications, compare). The OpenCorpoChat → OpenChat rename is tracked in the open-chat repository.

### 2026-12-01: ADRs accepted

- **Done:** the owner accepted ADRs 0007–0011. Status lines, the ADR index, PLAN §4 and this page are updated. M1 is unblocked.

### 2026-12-01: M0 foundation

- **Done:** standalone repo layout (ADR 0011) mirroring Chat; pinned brand corpus with generated tokens and `brand:check` in error mode; ported Chat's config (brand-prefixed), db, ids, errors, crypto, `route()`/OpenAPI, settings, audit, sessions, OIDC and realtime hub; auth (setup, password, invites, TOTP with server-side enforcement, sessions, OIDC); admin API and console; setup wizard (PRD B-1 question and sample-project opt-in, stored for M1); app shell (light, dark, compact, 360 px); CLI (`migrate`, `create-admin`, `reset-password`, `doctor`); Dockerfile, compose with Caddy; CI (lint, format, brand, typecheck, tests on SQLite and Postgres, e2e, license gate, Docker build), release signing, governance.
- **Verified locally:** 67 unit and integration tests, including the full OIDC flow against a mock IdP and 100% branch coverage on `permissions.ts`; 6 Playwright e2e tests; lint, format, typecheck, build, `brand:check`, license gate (109 production deps).
- **Not verified locally:** Docker image build (no Docker on the dev machine; the CI `docker` job covers it) and the Postgres suite (CI covers it).
- **Deferred (by plan):** sample project seeding (M1 needs proofs first; the setup answer is stored as `sampleProjectRequested`); keyboard shortcuts overlay (`?`) lands with the first shortcuts in M1; backup, restore and export CLI (M4); `/metrics` (M4).
- **Next:** M1 (Proof core). Load `proof-rendering-pipeline`, `proof-viewer-annotation` and `suite-core-conventions`. ADRs 0007–0010 are accepted.
