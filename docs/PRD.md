# OpenProof — Product Requirements Document

|                |                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------- |
| **Status**     | Draft v1.0 — for build                                                                            |
| **Date**       | 2026-11-30                                                                                        |
| **License**    | AGPL-3.0-only                                                                                     |
| **Product**    | Proof (working name **OpenProof**; identifiers from `brand/brand.json → products.proof`)          |
| **Suite**      | Open Suite. See `docs/suite/SUITE-PLAN.md` for the monorepo, core packages and brand corpus        |
| **Reference**  | OpenCorpoChat (`products/chat`) is the reference implementation for conventions, quality and docs |
| **Audience**   | Maintainers, Claude Code sessions building Proof, contributors, and orgs evaluating self-hosting  |

> **How Claude Code should use this document.** It defines *what* and *why*, plus the architectural decisions that must not drift. The `proof-*` skills define *how* for each subsystem. Execute one milestone at a time (§14), loading the skills listed for it, and stop at its exit criteria.

---

## 1. Problem

Agencies, in-house creative teams and marketing departments send work out for review all day: banners, decks, packaging PDFs, social cuts, radio spots. The feedback loop is usually one of two things:

1. **Email and screenshots.** Comments arrive in five threads, nobody knows which version is current, and "approved" means a thumbs-up emoji nobody can find in three months.
2. **A proofing SaaS.** These tools work, but they are priced for enterprises:
   - per-seat or tiered team fees, with automation, workflow stages, SSO and compliance features held back for higher plans;
   - review history, the agency's evidence of what a client approved, locked inside the vendor;
   - client reviewers who must create accounts or accept vendor tracking to leave a comment.

Open-source options barely exist. There are file-sharing tools with comments, and DAMs with a light review feature, but no self-hosted product does proofing properly: version stacks, pinned annotations, frame-accurate video comments, compare, staged approvals and an audit-grade decision record.

## 2. Vision

> **One container, one command, one afternoon — and a 50-person agency has a review-and-approval system its clients enjoy using, with a decision record it owns forever.**

OpenProof is built to be:

1. **Complete for small teams.** Everything an agency or in-house team under 200 people needs to run reviews. No paid tier, no feature flags held back.
2. **Easy for reviewers.** An external reviewer opens a link and comments within 60 seconds. No account, no install, no tutorial needed.
3. **Trustworthy as evidence.** Every decision is tied to the exact bytes of the version reviewed (SHA-256), the reviewer's identity and the time. The record is exportable.
4. **Trivial to operate.** SQLite and local disk by default. Postgres, S3, SMTP and an admin-supplied ffmpeg are optional upgrades.
5. **Legally clean.** Original implementation, open formats, browser-native codecs, documented-API importers only.

## 3. Target users and personas

| Persona                        | Description                                              | Key needs                                                                                                   |
| ------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Creator**                    | Designer, editor, copywriter, motion artist              | Upload fast, see exactly what to change, compare versions, mark feedback done, avoid email                   |
| **Producer / Account manager** | Runs the review process, often client-facing             | Set up reviews in a minute, choose who decides, chase late reviewers automatically, prove what was approved  |
| **Internal reviewer**          | Creative director, copy chief, legal/compliance          | Review queue, internal-only comments clients never see, quick decisions                                      |
| **External reviewer (Guest)**  | Client stakeholder, partner, freelancer                  | Open a link and comment without an account; clear "what do you need from me"; works on a phone               |
| **Decision maker**             | The person whose decision closes a stage                 | Know when it's their turn, see the outstanding comments, decide with confidence                              |
| **Admin**                      | Office manager / IT generalist                           | Easy install, SSO, storage management, backups, retention, user management                                   |
| **Integrator**                 | Developer at the org                                     | REST API, webhooks, CLI upload from render farms and CI, Chat integration                                    |
| **Forker**                     | Developer elsewhere                                      | Readable code, renderer plug-in point, clear module boundaries                                               |

**Scale target:**

- up to 200 internal users per instance, and up to 2,000 distinct external reviewers per year;
- 50,000 proofs and 500 GB of source media on local disk (more on S3);
- 25 concurrent viewers on one proof with realtime comments;
- hardware: 2 vCPU / 4 GB RAM recommended when video is used; 1 vCPU / 2 GB for image and PDF-only teams.

## 4. Principles

1. **Batteries included, nothing required.** Inherited from Chat. Every external dependency is optional and has a fallback.
2. **The API is the product.** Inherited. The viewer uses only the public REST and WebSocket API.
3. **Reviewers never need an account.** Identity for external reviewers is a verified email and a name (§8.5, ADR 0010).
4. **The work is the hero.** The viewer surround is neutral (`viewerCanvas` tokens). Chrome collapses. The artwork is never covered by UI the user didn't ask for.
5. **Evidence over assertion.** Decisions, versions and comments are immutable facts with timestamps and hashes. Edits keep history. Nothing is silently rewritten.
6. **Untrusted files are hostile until rendered.** Every parser runs in an isolated, resource-capped worker (§8.6).
7. **Degrade with directions.** When a format can't be rendered, say exactly why and what to do ("Re-save with *PDF Compatible File* on"), never just "unsupported".
8. **Browsers decode media.** No patent-encumbered codecs ship in the image (ADR 0008).
9. **Privacy by default.** No telemetry. No third-party calls unless configured. Guest data is minimized and deletable.

## 5. IP and legal guardrails (non-negotiable)

All of Chat PRD §5 applies (no copied code, nominative-only marks, no copied visual identity, no reverse engineering, DCO, license gate, SPDX). Proof adds:

- **Formats.** Only open or publicly specified formats are parsed. PSD is read through the published file-format specification via an MIT library. AI files are read **only** through their embedded PDF compatibility layer. INDD contents are **not** parsed; only the embedded XMP thumbnail is shown, with guidance to upload a PDF export.
- **Codecs.** No encoder or decoder for patent-encumbered formats ships in the default image. Playback uses the browser's licensed decoders. Optional server transcoding uses an ffmpeg binary the **admin** supplies and configures (`OPROOF_FFMPEG_PATH`). Proxies we generate use royalty-free codecs (VP9/Opus in WebM).
- **No unbacked claims.**
  - A decision record is "a record of a decision made in OpenProof". It is never called a legally binding electronic signature.
  - The viewer is never called color-accurate or a contract proof. The UI states when a source is CMYK or carries an ICC profile, and that on-screen color is approximate.
  - No claims of 21 CFR Part 11, SOC 2 or HIPAA compliance.
- **Importers** use only the vendors' publicly documented APIs, with the customer's credentials, at documented rate limits (§9). Vendor names appear only on the import screen and in the migration doc.
- **Sample content** for onboarding is original or CC0, recorded in `REUSE.toml`. No stock imagery of real brands or people.

## 6. Scope — features

Priority key: **P0** = v1.0 launch blocker, **P1** = v1.x, **P2** = later / community.

### 6.1 Workspace and identity (from `core-auth`)

| ID  | Feature                                                                                                                                                | Pri |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --- |
| W-1 | Single organization per instance; first-run setup wizard (owner, org name, sample project opt-in)                                                       | P0  |
| W-2 | Roles: **owner**, **admin**, **member** (internal), **bot**; external reviewers are **guests** (separate identity model, ADR 0010)                       | P0  |
| W-3 | Email + password, invites, TOTP 2FA, OIDC SSO, session management: identical behaviour to Chat via `core-auth`                                          | P0  |
| W-4 | Teams (groups) usable as reviewer sets (`@creative`, `@legal`)                                                                                           | P1  |
| W-5 | Client organizations: named external orgs with domain(s), a logo, and default reviewers; guests matched by email domain                                  | P1  |
| W-6 | Guest upgrade: a repeat external reviewer can be given a password or OIDC login and a client-portal view (still guest-scoped)                            | P2  |
| W-7 | SCIM provisioning                                                                                                                                        | P2  |

### 6.2 Organization

| ID  | Feature                                                                                                                      | Pri |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | --- |
| O-1 | **Projects** (e.g. per client campaign): name, description, optional client, due date, members with project role (manager / contributor / viewer) | P0  |
| O-2 | **Folders** inside projects (nested, ordered)                                                                                | P0  |
| O-3 | **Proofs** inside folders: the reviewable unit, holding a **version stack**                                                  | P0  |
| O-4 | Proof metadata: owner, due date, labels (org-defined, colored from token palette), description                               | P0  |
| O-5 | Project archive/unarchive; archived projects are read-only and excluded from inboxes                                          | P0  |
| O-6 | Bulk actions: move, label, archive, start review, download originals                                                          | P1  |
| O-7 | Proof bundles: review several proofs as one set (e.g. 12 banner sizes) with one workflow and one decision per reviewer        | P1  |
| O-8 | Project templates (folders + default workflow + default reviewers)                                                            | P1  |

### 6.3 Upload and versions

| ID  | Feature                                                                                                                                       | Pri |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| U-1 | Upload by button, drag-and-drop and paste; multiple files create multiple proofs                                                               | P0  |
| U-2 | **Resumable uploads** (tus protocol) up to `OPROOF_MAX_UPLOAD_MB` (default 5,120 MB); pause/resume; survives network drops                     | P0  |
| U-3 | **New version** by dropping a file on an existing proof; versions are numbered and immutable; version note                                      | P0  |
| U-4 | SHA-256 of each source computed during upload; duplicate detection warns ("identical to v3")                                                   | P0  |
| U-5 | Version stack UI: switch versions, see who uploaded what and when, download any original (permission-gated)                                     | P0  |
| U-6 | Render progress in realtime (queued → processing → ready/failed with actionable message); retry; admin can re-render                            | P0  |
| U-7 | Upload via API and CLI (`oproof upload <file> --proof <id> --note "…"`), for render farms and CI                                                | P1  |
| U-8 | Watch-folder ingest on the server (admin-configured path → project)                                                                            | P2  |
| U-9 | Replace a broken upload within 10 minutes without creating a new version (same uploader, no comments yet)                                       | P1  |

### 6.4 Formats and rendering

| ID   | Format                                                     | Pri | How it's rendered (see §8.6)                                                                                                                                                                                                                  |
| ---- | ---------------------------------------------------------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-1  | JPEG, PNG, WebP, GIF (incl. animated), AVIF, BMP, TIFF (incl. multi-page) | P0  | `sharp`/libvips: web preview, Deep Zoom tiles above 4,096 px, ICC → sRGB conversion with original profile noted; animated GIF plays natively with frame-step                                                                                    |
| F-2  | SVG                                                        | P0  | **Rasterized server-side** (`@resvg/resvg-js`) for viewing; raw SVG never served on the app origin                                                                                                                                             |
| F-3  | PDF (multi-page, vector)                                   | P0  | `pdfjs-dist`: vector rendering in the viewer (crisp at any zoom), text layer for selection/highlight comments; server renders thumbnails and extracts text for search with the same engine                                                     |
| F-4  | Adobe Illustrator (.ai) saved with PDF compatibility       | P0  | Opened as PDF via its compatibility layer; without it, fail with save-again guidance                                                                                                                                                             |
| F-5  | Photoshop (.psd/.psb)                                      | P0  | `ag-psd` (MIT) reads the flattened composite; without one, fail with *Maximize Compatibility* guidance. Layer list in P1                                                                                                                         |
| F-6  | Video: MP4, MOV, WebM, M4V                                 | P0  | Browser plays the original (browser-licensed decoders); poster, scrub sprites and metadata generated **client-side** (ADR 0008); optional server proxies (VP9/Opus WebM) if `OPROOF_FFMPEG_PATH` is set                                          |
| F-7  | Audio: MP3, WAV, AAC/M4A, OGG/Opus, FLAC                   | P0  | Browser decodes; waveform peaks computed client-side (WebAudio) and stored; server-side via ffmpeg if configured                                                                                                                                 |
| F-8  | Video codecs the browser can't play (ProRes, DNxHR, HEVC on some browsers) | P1  | Requires admin ffmpeg → VP9 WebM proxy; otherwise a clear message naming the codec and the fix                                                                                                                                                  |
| F-9  | Office docs: DOCX, PPTX, XLSX, ODF                         | P1  | Admin-supplied LibreOffice headless (`OPROOF_LIBREOFFICE_PATH`) → PDF → F-3 pipeline; macros disabled                                                                                                                                         |
| F-10 | HTML5 banner packages (.zip with index.html)               | P1  | Served **only** from `OPROOF_CONTENT_URL` (separate origin) in a sandboxed iframe; comments anchored to time + position; disabled without content origin                                                                                       |
| F-11 | PSD/AI layer visibility toggling                           | P1  | PSD layer images from `ag-psd`; AI optional content groups via pdf.js                                                                                                                                                                            |
| F-12 | EPS, PostScript                                            | P2  | Admin-supplied Ghostscript (`OPROOF_GS_PATH`, `-dSAFER`) → PDF                                                                                                                                                                                  |
| F-13 | 3D: glTF/GLB                                               | P2  | three.js viewer; comments pinned to mesh-local coordinates + saved camera pose                                                                                                                                                                   |
| F-14 | Live web page URL proofs                                   | P2  | Out of scope for v1 (needs headless browser service + SSRF surface)                                                                                                                                                                              |
| F-15 | InDesign (.indd)                                           | P1  | Embedded XMP thumbnail only + "Export a PDF for review" guidance. Contents never parsed                                                                                                                                                           |
| F-16 | HEIC/HEIF                                                  | P2  | Only where the admin's libvips build includes it, or converted client-side by browsers that decode it                                                                                                                                            |
| F-17 | Color information panel                                    | P0  | Shows color mode (RGB/CMYK/Gray), embedded ICC profile name, dimensions, DPI, page size (PDF points → mm/in), duration, fps, codec; CMYK sources show "On-screen color is approximate"                                                            |

### 6.5 Viewer

| ID   | Feature                                                                                                                                                                  | Pri |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- |
| V-1  | Zoom (fit, 100%, 25–3200%, pinch, Ctrl/⌘-scroll), pan (space-drag, scroll, touch), keyboard zoom/pan, minimap above 400%                                                  | P0  |
| V-2  | Canvas background: neutral gray (default), dark gray, black, white, checkerboard (transparency)                                                                          | P0  |
| V-3  | Multi-page navigation: page strip, page number entry, keyboard PgUp/PgDn, per-page comment counts                                                                         | P0  |
| V-4  | Video player: play/pause, J/K/L shuttle, frame step (←/→ with modifier), playback rate 0.25–2×, loop range, SMPTE timecode or frames or seconds display, volume, fullscreen | P0  |
| V-5  | Audio player with waveform, time-range selection, zoomable waveform                                                                                                       | P0  |
| V-6  | Comment markers on canvas, page strip, video timeline and waveform; hover previews; click jumps to the thread                                                             | P0  |
| V-7  | Panels: comments (right), versions/info (left); both collapsible; "focus mode" hides all chrome                                                                           | P0  |
| V-8  | Presence: who is viewing this proof now (avatars); follow-along mode where a presenter's view drives others' viewers                                                      | P1  |
| V-9  | Live cursors during follow-along                                                                                                                                          | P2  |
| V-10 | Measure tool (distance in px/mm using PDF points or image DPI)                                                                                                            | P1  |
| V-11 | Color picker readout (sRGB hex of rendered pixel; labelled as rendered, not source)                                                                                       | P1  |
| V-12 | Safe-area / aspect guides for video and social formats (9:16, 1:1, 4:5, 16:9; title-safe)                                                                                 | P1  |
| V-13 | Mobile viewer: full review (comment, decide) on 360 px screens                                                                                                            | P0  |

### 6.6 Annotation and comments

| ID   | Feature                                                                                                                                                                    | Pri |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| A-1  | Comment types: **pin**, **rectangle**, **ellipse**, **arrow**, **freehand**, **text highlight** (PDF text layer), **general** (no anchor)                                    | P0  |
| A-2  | Time-anchored comments on video/audio: at a frame/instant or over a **range** (in/out), optionally with a shape on that frame                                               | P0  |
| A-3  | Threads: replies, @mentions (internal users; guests can mention participants they can see), markdown subset, attachments (reference images), reactions                     | P0  |
| A-4  | Thread numbering per version (#1, #2…) stable for discussion ("see #4")                                                                                                     | P0  |
| A-5  | **Resolve / reopen**; filter open/resolved; "resolved by" shown                                                                                                            | P0  |
| A-6  | **Visibility:** *Everyone* or *Internal only*; internal threads are visually distinct and never sent to guests (API, realtime, email, export-for-guest)                       | P0  |
| A-7  | **Carry forward:** on a new version, open threads from the previous version appear ghosted at the same normalized position; creator chooses per thread: carry, resolve, or leave | P0  |
| A-8  | Edit own comment (history kept, "edited" shown); delete shows tombstone; admins can delete any                                                                              | P0  |
| A-9  | Annotation color from the 8-color annotation palette; every shape has a contrasting outline so it reads on any artwork                                                      | P0  |
| A-10 | Keyboard and screen-reader creation: crosshair moved by arrow keys, Enter places; list view of all annotations sorted by page → position or time                           | P0  |
| A-11 | Comments as tasks: assignee + due; "My tasks" view; creator marks done = resolve                                                                                           | P1  |
| A-12 | Export comments: PDF summary (thumbnail crops + thread text), CSV                                                                                                           | P1  |
| A-13 | Annotated PDF export (burn-in shapes and numbered pins over the artwork)                                                                                                    | P1  |
| A-14 | Comment templates / saved replies for producers                                                                                                                            | P2  |
| A-15 | Drafts persist locally until posted; offline queue with retry                                                                                                              | P1  |

### 6.7 Compare

| ID  | Feature                                                                                                                     | Pri |
| --- | --------------------------------------------------------------------------------------------------------------------------- | --- |
| X-1 | Side-by-side any two versions with **synchronized** zoom/pan/page (and synchronized playback for video)                      | P0  |
| X-2 | Overlay with opacity slider (onion skin) and swipe (draggable divider)                                                      | P0  |
| X-3 | **Difference** view: per-pixel diff heatmap at preview resolution (images, PDF pages, video frame)                          | P1  |
| X-4 | **Text diff** for PDFs: changed words highlighted on both versions using the text layers                                     | P1  |
| X-5 | Compare different proofs (e.g. two banner sizes) side by side                                                               | P2  |

### 6.8 Decisions and workflows

| ID   | Feature                                                                                                                                                                                                                            | Pri |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| D-1  | Decisions per reviewer per version: **Approved**, **Approved with changes**, **Changes required**, **Not relevant** (reviewer opts out); optional note                                                                              | P0  |
| D-2  | Single-stage review (P0 default): reviewers + optional decision maker(s); rule **all** / **any** / **decision maker only**                                                                                                         | P0  |
| D-3  | **Multi-stage workflows**: ordered stages (e.g. Internal → Client → Legal), each with reviewers, rule (all / any / decision maker / quorum N), deadline offset, auto-start next stage, lock proof on final approval                 | P1  |
| D-4  | Workflow templates (org and project level); apply on upload                                                                                                                                                                         | P1  |
| D-5  | Proof status derived from the workflow: Draft → In review → Changes required / Approved with changes / Approved; displayed everywhere with icon + label                                                                              | P0  |
| D-6  | New version behaviour: configurable per workflow: restart current stage (default), restart from stage 1, or continue                                                                                                               | P0  |
| D-7  | **Decision record** for every decision: version SHA-256, version number, reviewer identity (user or verified guest email + name), timestamp (UTC), stage, IP and user agent, note, open-comment count at decision time. Append-only | P0  |
| D-8  | **Approval certificate** PDF (per proof or per version): decisions, stage history, version hashes, thumbnails (Appendix A)                                                                                                         | P1  |
| D-9  | Reminders before/at/after deadline (configurable cadence), overdue badge, escalation to stage owner                                                                                                                                | P1  |
| D-10 | Decision on behalf of: producer records a decision received by phone/email, with the reason, marked "Recorded by <name> on behalf of <reviewer>"                                                                                    | P1  |
| D-11 | Decision guard: when open comments exist, "Approved" asks "There are 3 open comments. Approve anyway?" (configurable)                                                                                                              | P0  |
| D-12 | Lock: approved + locked proofs reject new comments/versions until a manager unlocks (audit-logged)                                                                                                                                 | P1  |

### 6.9 Sharing and external review

| ID   | Feature                                                                                                                                                                         | Pri |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| S-1  | **Invite reviewers by email** (internal users or guests). Guests receive a **magic link** that signs them into that proof only                                                  | P0  |
| S-2  | **Share links** for a proof or folder: permissions (view / comment / download originals / decide), optional password, expiry, revoke; identity prompt (name + email, verified by code if *decide* or *comment* is enabled) | P0  |
| S-3  | Guest experience: no account, no install; a first-visit 3-step coach (how to comment, how to decide, where to find replies); works at 360 px                                     | P0  |
| S-4  | Guest scoping: guests see only proofs they were invited to or that a valid share link grants, only *Everyone* threads, and only participants marked visible to guests            | P0  |
| S-5  | Hide internal team identities from guests (show "Agency team" instead of names); org- or project-level                                                                          | P1  |
| S-6  | Dynamic watermark on previews for guests (name + email + time, tiled, subtle); originals download disabled by default for guests                                                | P1  |
| S-7  | Client portal: per-client landing page listing everything awaiting that client                                                                                                 | P2  |
| S-8  | Guest data control: guest can see and delete their own comments (tombstoned in the record) and request data export; admin can erase a guest (decisions keep a pseudonymized record) | P1  |

### 6.10 Notifications (from `core-notify`)

| ID  | Feature                                                                                                                                      | Pri |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| N-1 | In-app notifications: mentions, replies, new versions, decisions, stage changes, assignment, due soon                                         | P0  |
| N-2 | Email: per-event for reviewer requests and mentions, batched digest for everything else (configurable delay); guests get email only          | P0  |
| N-3 | Web Push (PWA) for internal users                                                                                                            | P0  |
| N-4 | Per-proof follow/unfollow; per-user preferences; quiet hours                                                                                 | P0  |
| N-5 | Reply-by-email for comments (inbound via an admin-configured IMAP mailbox or SMTP pipe)                                                       | P2  |

### 6.11 Inbox, search and dashboards

| ID  | Feature                                                                                                                                            | Pri |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| Q-1 | **My reviews** inbox: proofs awaiting my decision, ordered by due date; overdue first                                                               | P0  |
| Q-2 | **Proof list** with filters: project, status, owner, reviewer, label, due, overdue, has open comments; saved views                                  | P0  |
| Q-3 | Full-text search over proof names, descriptions, comment text and PDF text (SQLite FTS5 / Postgres tsvector via the existing `SearchProvider` pattern) | P0  |
| Q-4 | Quick switcher (Ctrl/⌘-K) for projects and proofs                                                                                                  | P0  |
| Q-5 | Producer dashboard: in review / overdue / awaiting client / approved this week; reviewer response-time table; all computed locally                   | P1  |
| Q-6 | Activity timeline per proof (uploads, comments, decisions, stage changes, shares)                                                                   | P0  |

### 6.12 Integrations and API

| ID  | Feature                                                                                                                                                                                         | Pri |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| I-1 | REST API (OpenAPI 3.1, generated docs) covering everything the UI does                                                                                                                          | P0  |
| I-2 | Realtime WebSocket API (documented events, §8.8)                                                                                                                                                | P0  |
| I-3 | API tokens and bot accounts with scopes (`proofs:read`, `proofs:write`, `comments:write`, `decisions:read`, `admin`)                                                                            | P0  |
| I-4 | Outgoing webhooks, suite envelope + `X-Suite-Signature` HMAC: `proof.created`, `version.created`, `render.ready`, `render.failed`, `comment.created`, `thread.resolved`, `decision.created`, `stage.completed`, `proof.approved` | P0  |
| I-5 | Chat integration: post review requests, decisions and approvals into a Chat channel via Chat's incoming webhook; per-project channel setting                                                     | P0  |
| I-6 | Chat slash command endpoint (`/proof inbox`, `/proof approve <id>` with confirmation link)                                                                                                       | P1  |
| I-7 | CLI: `oproof upload`, `oproof proofs list`, `oproof export`, plus core CLI                                                                                                                      | P1  |
| I-8 | Embeddable review player (iframe + signed, expiring token) for client portals                                                                                                                  | P2  |
| I-9 | Design-tool plugins (Adobe UXP, Figma) to send artboards as new versions, using each vendor's public plugin API                                                                                 | P2  |

### 6.13 Import and migration

| ID  | Feature                                                                                                                                                                          | Pri |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| M-1 | **Archive import:** a folder or `.zip` → projects/folders/proofs (path mapping preview), version detection by filename patterns (`_v2`, `-r3`, `v002`)                           | P0  |
| M-2 | **Import from Ziflow** via its documented REST API (customer API key): proofs, versions, files, comments with positions, replies, decisions as historical records, reviewers as guests | P1  |
| M-3 | **Import from Filestage** via its documented API (customer API key)                                                                                                              | P1  |
| M-4 | **Import from Frame.io (V4)** via the documented Adobe Developer Console API (customer OAuth): projects, files, version stacks, comments incl. frame-anchored and annotations      | P1  |
| M-5 | Import preview → run → report → undo, using the `core-migrate` engine shape proven by Chat's Slack/Teams importer                                                                | P1  |
| M-6 | Full export (`oproof-export`): JSONL + originals + decision records; documented format; re-importable                                                                            | P0  |

### 6.14 Administration and compliance

| ID  | Feature                                                                                                                                         | Pri |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| C-1 | Admin console (from `core-*`): users, invites, roles, settings, OIDC, 2FA policy, audit log, storage usage, render queue health                   | P0  |
| C-2 | Audit log: logins, shares created/revoked, guest access, downloads of originals, decisions, unlocks, deletions, exports, settings changes         | P0  |
| C-3 | Retention: auto-archive projects N days after last activity; purge renditions of archived projects (originals kept); purge after N days (opt-in) | P1  |
| C-4 | Legal hold on projects (exempt from purge)                                                                                                      | P2  |
| C-5 | Data-subject requests: export/erase user or guest                                                                                               | P1  |
| C-6 | Storage quotas: per-org and per-project; warn at 80%                                                                                            | P1  |
| C-7 | Backup & restore commands (`oproof backup`, `oproof restore`), including storage                                                                 | P0  |
| C-8 | `oproof doctor`: checks config, storage write, SMTP, optional binaries (versions + license notice), content-origin isolation, clock skew           | P0  |

### 6.15 Onboarding

| ID  | Feature                                                                                                                                                                       | Pri |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| B-1 | First-run wizard adds: "What will you review most?" (images / documents / video / mixed) → sets default workflow and canvas, offers sample project                             | P0  |
| B-2 | **Sample project** with original sample assets (a 3-version banner, a 4-page PDF, a 20-second clip), pre-seeded threads and a decision, so every feature is visible on day one | P0  |
| B-3 | **First review in 60 seconds** checklist: upload → invite a reviewer (yourself as guest, to see the guest view) → leave a comment → record a decision; dismissible             | P0  |
| B-4 | Role-aware empty states (creator, producer, reviewer) with one primary action each                                                                                            | P0  |
| B-5 | Guest first-visit coach (3 steps, skippable, never shown again for that email)                                                                                                | P0  |
| B-6 | Import CTA on empty org ("Coming from another tool? Import your proofs")                                                                                                      | P1  |
| B-7 | Keyboard shortcuts overlay (`?`) and a printable one-page cheat sheet                                                                                                         | P0  |

### 6.16 Clients

| ID  | Feature                                                                                         | Pri |
| --- | ----------------------------------------------------------------------------------------------- | --- |
| L-1 | Responsive web app; installable PWA (offline shell, Web Push, app badge)                        | P0  |
| L-2 | Light/dark/system; compact density; i18n with English shipped                                    | P0  |
| L-3 | Last 2 versions of Chromium, Firefox, Safari (desktop and mobile)                                 | P0  |
| L-4 | Desktop drop-uploader (Tauri) with watch folders                                                 | P2  |

### 6.17 Explicit non-goals for v1

- Multi-tenant SaaS hosting (one org per instance)
- Color-managed soft proofing or certified contract proofing
- Legally qualified electronic signatures (use a dedicated e-signature tool and link to it)
- Asset library and brand portal (that's the suite's DAM product; Proof exports into it later)
- Project management (tasks, timelines, resourcing), beyond comment-tasks (A-11)
- Built-in AI features; nothing ships that calls an external AI service. Integrators can use the API.
- Editing the artwork (no in-browser design tools)

## 7. Non-functional requirements

| Area                  | Requirement                                                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Performance**       | Viewer first meaningful paint < 1.5 s on broadband for a ready proof; tile/page progressive loading; comment post → visible to other viewers p95 < 250 ms on LAN; proof list of 1,000 items renders < 300 ms (virtualized) |
| **Render latency**    | p95 on 2 vCPU: 24 MP JPEG < 5 s; 20-page PDF thumbnails + text < 20 s; 300 MB PSD composite < 30 s; client-side video poster + sprites for a 60 s 1080p clip < 15 s on a 2022 laptop                                       |
| **Render isolation**  | Each job in a child process: wall-clock timeout (default 120 s), memory cap (default 1,024 MB), max input pixels (default 268 MP), max PDF pages (default 500), max zip entries/ratio, no network (container mode)          |
| **Capacity**          | 200 internal users; 2,000 guests/year; 50k proofs; 25 concurrent viewers per proof                                                                                                                                         |
| **Footprint**         | Idle server < 250 MB RAM; render concurrency default = max(1, vCPU − 1)                                                                                                                                                    |
| **Uploads**           | Resumable; 5 GB default max; checksums verified; partial uploads garbage-collected after 24 h                                                                                                                              |
| **Security**          | OWASP ASVS L2; strict CSP; user content served with `Content-Disposition`, `nosniff`, sandbox CSP; HTML packages only from a separate origin; rate limits on auth, magic links, share passwords and uploads; all authz server-side |
| **Privacy**           | No outbound calls unless configured; guest PII limited to name, email, IP and user agent on decisions; IP retention configurable (default 365 days, then truncated)                                                       |
| **Accessibility**     | WCAG 2.2 AA; full keyboard operation including annotation creation; list equivalents for canvas, timeline and waveform                                                                                                    |
| **Reliability**       | Single node; restart < 10 s; render jobs persisted and resumed after restart; realtime reconnect with `sync?since=` gap-fill                                                                                               |
| **Upgrades**          | Forward-only transactional migrations on boot; renditions are cache (regenerable) and never required for restore                                                                                                          |
| **Observability**     | Structured JSON logs; `/healthz`, `/readyz`; optional Prometheus `/metrics` (render queue depth, durations, failures by format)                                                                                            |

## 8. Architecture

### 8.1 Overview

```
┌──────────────────────────────────── Browser / PWA ─────────────────────────────────────┐
│ React SPA ── REST ──┐  ┌── WebSocket (events, presence) ──┐   tus uploads (resumable)  │
│ Viewer: Stage + Renderers (Tiles │ pdf.js │ <video> │ waveform) + SVG annotation layer │
│ Client-side derivatives: video poster/sprites/metadata, audio peaks  ──▶ derivative API│
└─────────────────────┼──┼─────────────────────────────────┼───────────────────────────┘
                      ▼  ▼                                 ▼
          ┌──────────── Node.js server (Fastify) — products/proof/server ─────────────┐
          │ HTTP API · WS gateway · authz · workflow engine · notifications · search │
          │ tus endpoint · job queue (core-jobs) · webhooks · import engine          │
          └──────┬───────────────────┬──────────────────────────┬────────────────────┘
                 ▼                   ▼                          ▼
        SQLite / Postgres     Storage (local / S3)     Render workers (child processes,
                              originals + renditions    resource-capped; optional separate
                                                        container with no network)
                                                        sharp · pdfjs-dist · ag-psd · resvg
                                                        [optional, admin-supplied:
                                                         ffmpeg · LibreOffice · Ghostscript]
          Optional: OPROOF_CONTENT_URL — separate origin serving user content (HTML5 packages,
          original downloads) so nothing user-controlled ever executes on the app origin.
```

### 8.2 Tech stack (deltas from Chat in bold)

| Layer             | Choice                                                                                                                | Why                                                                               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Language/runtime  | TypeScript strict, Node ≥ 22.12                                                                                        | Same as Chat                                                                      |
| HTTP / realtime   | Fastify 5, `@fastify/websocket` via `core-realtime`                                                                    | Same as Chat                                                                      |
| DB                | Kysely, `better-sqlite3` / `pg` via `core-db`                                                                          | Same as Chat                                                                      |
| Validation        | Zod 4 shared schemas → OpenAPI                                                                                        | Same as Chat                                                                      |
| Web UI            | React 19 + Vite + React Router; Zustand stores patched by realtime events                                              | Matches Chat's actual stack (no TanStack Query; see SUITE-PLAN §9)               |
| **Uploads**       | **tus protocol: `@tus/server` + `@tus/file-store`/`@tus/s3-store` (MIT), `tus-js-client` (MIT)**                      | Open protocol, resumable, S3-compatible                                           |
| **Images**        | **`sharp` (Apache-2.0; bundles libvips, LGPL-3.0)**: previews, Deep Zoom tiles, ICC → sRGB                           | Fast, memory-efficient, maintained                                                |
| **SVG raster**    | **`@resvg/resvg-js` (MPL-2.0)**                                                                                       | Safe rasterization without a browser                                              |
| **PDF / AI**      | **`pdfjs-dist` (Apache-2.0)** in viewer and server (`@napi-rs/canvas`, MIT, for server raster)                        | One engine everywhere, so thumbnails match the viewer; vector zoom; text layer   |
| **PSD**           | **`ag-psd` (MIT)**                                                                                                    | Pure TS; composite + layers                                                       |
| **Media metadata**| **`mp4box.js` (BSD-3-Clause)** client-side for MP4/MOV fps/timescale; browser `<video>` + `requestVideoFrameCallback` + canvas for posters/sprites; WebAudio for peaks | No server decoders needed (ADR 0008)                                             |
| **Compare**       | **`pixelmatch` (ISC)**, **`diff` (BSD-3-Clause)** for PDF text                                                         | Small, proven                                                                     |
| **PDF export**    | **`pdf-lib` (MIT)** for certificates, annotated exports                                                              | Pure JS                                                                           |
| **3D (P2)**       | **three.js (MIT)**                                                                                                    | Standard                                                                          |
| Icons             | Lucide (ISC)                                                                                                          | Suite standard                                                                    |
| Optional binaries | ffmpeg (admin-supplied, LGPL build recommended), LibreOffice (MPL-2.0), Ghostscript (AGPL-3.0)                        | Invoked as separate programs by path; never bundled in the default image          |

Every version above must be re-verified at install time by `pnpm licenses:check`. The license table in this PRD is guidance, not the gate.

### 8.3 Package layout

```
products/proof/
├── shared/src/        # schemas.ts, entities.ts, events.ts, permissions.ts (pure authz), geometry.ts
│                      # (normalized coords, timecode math), workflow.ts (pure state machine)
├── server/src/
│   ├── index.ts · cli.ts · config.ts · app.ts · context.ts
│   ├── db/migrations/ # 0001_core (composed from core fragments), 0002_proof_initial, …
│   └── modules/
│       ├── projects/  # projects, folders, members, labels
│       ├── proofs/    # proofs, versions, version stack, carry-forward
│       ├── uploads/   # tus endpoint, checksum, finalize → enqueue render
│       ├── render/    # job runner, worker entry, per-format renderers, derivatives API
│       ├── review/    # threads, comments, reactions, attachments, visibility filters
│       ├── workflow/  # stages, decisions, decision records, reminders, locks
│       ├── sharing/   # guests, magic links, share links, watermark params
│       ├── search/    # SearchProvider (FTS5 / tsvector) over proofs, comments, PDF text
│       ├── notify/    # event → notification fan-out (in-app, email, push, Chat)
│       ├── integrations/ # tokens, webhooks, Chat slash endpoint
│       ├── import/    # sources: archive, ziflow, filestage, frameio → core-migrate engine
│       └── admin/     # settings, audit views, storage, render health, export
└── web/src/
    ├── viewer/        # Stage, Viewport, renderers/, annotation/, compare/, timeline/
    ├── review/        # comment panel, thread, composer, decision bar
    ├── projects/ · inbox/ · share/ (guest shell) · admin/ · onboarding/
    └── lib/           # api client, realtime, stores, i18n
```

### 8.4 Data model (Proof tables; core tables come from `core-*` fragments)

```
projects(id, name, description, client_id, status[active|archived], due_at, default_workflow_id,
         chat_webhook_url_enc, created_by, created_at, archived_at)
project_members(project_id, user_id, role[manager|contributor|viewer], created_at)
clients(id, name, domains_json, logo_file_id, created_at)                                  -- P1
folders(id, project_id, parent_id, name, position, created_at)
labels(id, name, color_token) / proof_labels(proof_id, label_id)
proofs(id, project_id, folder_id, bundle_id, name, description, kind[image|pdf|video|audio|design|
       document|html|model], status[draft|in_review|changes_required|approved_with_changes|approved],
       owner_id, current_version_id, workflow_id, due_at, locked_at, locked_by, created_at, updated_at)
proof_versions(id, proof_id, number, source_file_id, sha256, size, mime, original_name, note,
       uploaded_by, render_status[queued|processing|ready|failed|needs_client|needs_binary],
       render_error_code, render_error_detail, page_count, width, height, duration_ms, fps_num,
       fps_den, start_timecode, color_mode, icc_profile_name, dpi, page_sizes_json, created_at)
renditions(id, version_id, kind[preview|tiles|page_raster|page_thumb|text_layer|poster|sprite|
       proxy|waveform|layer_tree|layer_image|metadata], page, variant, storage_key, width, height,
       bytes, mime, produced_by[server|client:<user_id>], meta_json, created_at)
render_jobs(id, version_id, kind, status[queued|running|done|failed], attempts, run_after,
       started_at, finished_at, error, worker_id)                       -- persisted queue (core-jobs)
guests(id, email, email_verified_at, name, client_id, coached_at, erased_at, created_at)
guest_sessions(id, guest_id, token_hash, scope_type[proof|share_link], scope_id, ip, user_agent,
       created_at, last_seen_at, expires_at)
magic_links(id, guest_id|user_id, code_hash, purpose[sign_in|verify_email], proof_id,
       expires_at, used_at)
share_links(id, target_type[proof|folder|bundle], target_id, token_hash, can_view, can_comment,
       can_download, can_decide, password_hash, require_verified_email, watermark, expires_at,
       created_by, revoked_at, created_at)
participants(proof_id, principal_type[user|guest|team], principal_id, role[reviewer|
       decision_maker|viewer], stage_position, visible_to_guests, invited_by, invited_at,
       last_viewed_version_id, last_viewed_at)
threads(id, proof_id, version_id, number, page, frame_start, frame_end, time_start_ms,
       time_end_ms, shape_json, anchor_x, anchor_y, color_token, visibility[everyone|internal],
       status[open|resolved], resolved_by_type, resolved_by_id, resolved_at, carried_from_id,
       assignee_id, due_at, author_type, author_id, created_at)
comments(id, thread_id, author_type, author_id, body, edited_at, deleted_at, created_at)
comment_revisions(comment_id, body, edited_at)
comment_attachments(comment_id, file_id) / comment_reactions(comment_id, principal_type,
       principal_id, emoji) / comment_mentions(comment_id, principal_type, principal_id)
workflows(id, name, scope[org|project], project_id, on_new_version[restart_stage|restart_all|
       continue], require_confirm_open_comments, is_template, created_by, created_at)
workflow_stages(id, workflow_id, position, name, rule[all|any|decision_maker|quorum], quorum_n,
       deadline_hours, auto_start, lock_on_approve, reminder_cadence_json)
proof_stages(id, proof_id, position, name, rule, quorum_n, status[pending|active|complete|skipped],
       outcome, started_at, due_at, completed_at)
decisions(id, proof_id, version_id, version_sha256, stage_id, principal_type, principal_id,
       principal_email_snapshot, principal_name_snapshot, decision[approved|approved_with_changes|
       changes_required|not_relevant], note, open_threads_count, recorded_by_user_id,
       on_behalf_reason, ip, user_agent, created_at, superseded_by)       -- append-only
activity(id, proof_id, actor_type, actor_id, type, data_json, created_at)
imports(id, source[archive|ziflow|filestage|frameio], status, options_json, report_json,
       created_by, created_at, finished_at) / import_map(import_id, source_type, source_id,
       target_type, target_id)                                          -- enables undo
```

- **Conventions** (inherited): ULID ids; ISO-8601 UTC text timestamps; 0/1 booleans; JSON as text.
- `principal_type` + `principal_id` is the polymorphic actor pattern (user, guest or team). Snapshots on `decisions` keep the record intact after a guest is erased (name → "Erased reviewer", email → salted hash).
- `decisions` and `activity` are append-only: no UPDATE except `superseded_by` (set when the same principal decides again on the same version and stage).

### 8.5 Authorization model

All rules are pure functions in `products/proof/shared/src/permissions.ts`, at 100% branch coverage.

| Action                              | Owner/Admin | Project manager | Contributor | Project viewer | Reviewer (user) | Guest (invited) | Share-link visitor            |
| ----------------------------------- | :---------: | :-------------: | :---------: | :------------: | :-------------: | :-------------: | :---------------------------: |
| View proof (current + all versions) | ✓           | ✓               | ✓           | ✓              | ✓               | ✓ ¹             | ✓ ¹ if `can_view`             |
| See *internal* threads              | ✓           | ✓               | ✓           | ✓              | ✓               | ✗               | ✗                             |
| Comment (everyone)                  | ✓           | ✓               | ✓           | ✗              | ✓               | ✓               | if `can_comment` + identified |
| Comment (internal)                  | ✓           | ✓               | ✓           | ✗              | ✓               | ✗               | ✗                             |
| Decide                              | if participant | if participant | if participant | ✗          | if participant in active stage | if participant in active stage | if `can_decide` + verified email |
| Upload version                      | ✓           | ✓               | ✓           | ✗              | ✗               | ✗               | ✗                             |
| Manage workflow / participants      | ✓           | ✓               | owner of proof | ✗           | ✗               | ✗               | ✗                             |
| Create / revoke share links         | ✓           | ✓               | ✓ (view/comment only) | ✗     | ✗               | ✗               | ✗                             |
| Download original                   | ✓           | ✓               | ✓           | ✓              | ✓               | per invite ²    | if `can_download`             |
| Unlock approved proof               | ✓           | ✓               | ✗           | ✗              | ✗               | ✗               | ✗                             |

¹ Guests can see older versions by default (configurable per project: current only).
² Default off for guests.

- Anything outside a principal's scope returns **404**, never 403. Existence is a secret.
- Filters are applied in the **query layer** (`review` module helpers take an `Actor` and add visibility predicates). Never filter in memory after fetching.
- Realtime fan-out applies the same predicates per connection. An internal thread event is never serialized to a guest socket.

### 8.6 Render pipeline

1. **Finalize upload** (tus `onUploadFinish`): verify size and SHA-256, sniff the type from magic bytes (never trust the extension), create the `proof_versions` row, and enqueue `render_jobs`.
2. **Job runner** (`core-jobs`): a persisted queue with concurrency `OPROOF_RENDER_CONCURRENCY`, exponential retry (max 3), and resume after restart.
3. **Worker isolation:** every job runs in a **child process** (`node --max-old-space-size=<cap>` plus OS limits where available). It gets wall-clock timeout, max input pixels (`sharp({ limitInputPixels })`), max PDF pages, zip-bomb guards (entry count, total size, compression ratio) and a temp dir wiped after the job.
   - `OPROOF_RENDER_MODE=container` runs the same image as a separate `oproof-renderer` service with `network_mode: none` and a read-only root filesystem. That's the recommended production setup.
4. **Per-format renderer** (one module each, same interface `render(input, limits) → Rendition[] | RenderError`):

   | Kind         | Server work (default image)                                                                                                    | Client work (uploader's/first viewer's browser)                                    | Optional binary   |
   | ------------ | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- | ----------------- |
   | image        | metadata, ICC → sRGB preview (≤ 4,096 px), Deep Zoom tiles (`.dzi`, 256 px, WebP) when larger, thumbnail                        | —                                                                                  | —                 |
   | svg          | resvg raster at 2× intrinsic size (capped), then the image path                                                                | —                                                                                  | —                 |
   | pdf / ai     | page count, page sizes (pt), per-page thumbnails (pdf.js + canvas), text layer JSON per page (for search, highlight, text diff) | vector rendering on demand                                                         | —                 |
   | psd          | composite → image path; layer tree JSON (P1)                                                                                   | —                                                                                  | —                 |
   | video        | container sniff only (no decode)                                                                                               | metadata (mp4box.js), poster, scrub sprite sheet (10×10 grid per segment), first-frame check | ffmpeg → VP9/Opus WebM proxies 1080p/720p, posters, sprites |
   | audio        | container sniff only                                                                                                           | peaks (WebAudio, 2 channels, ~800 peaks/min), duration                             | ffmpeg → peaks    |
   | office       | —                                                                                                                              | —                                                                                  | LibreOffice → PDF → pdf path |
   | html (P1)    | unzip with limits to content storage; find entry; static scan (size, external hosts list shown to the uploader)               | —                                                                                  | —                 |

5. **Client derivatives** (ADR 0008):
   - When a version has `render_status = needs_client`, the first **internal** user to open it runs the derivative job in a Web Worker and uploads the results to `POST /api/v1/versions/:id/derivatives` (signed, size-limited, MIME-checked).
   - The server validates dimensions and duration against the container metadata and marks the renditions `produced_by = client:<user_id>`.
   - Guests never produce derivatives. Derivatives are previews only. Decisions hash the **source**, never a derivative.
6. **Errors** are typed codes (`psd_no_composite`, `ai_no_pdf_compat`, `codec_unsupported_in_browser`, `needs_ffmpeg`, `too_many_pixels`, `pdf_encrypted`, `corrupt`, `timeout`) with localized, actionable messages.
7. **Storage keys:** `proofs/<proofId>/v<n>/source`, `proofs/<proofId>/v<n>/r/<kind>/<page|frame>/<variant>`. Renditions are cache: `oproof render --rebuild` regenerates them all.

### 8.7 Viewer architecture

- **Stage** holds a `Viewport` (zoom, pan, rotation 0/90/180/270, page/frame). **Renderers** implement `mount / render(viewport) / dispose`:
  - `TileRenderer` (custom canvas Deep Zoom: computes the level from zoom × devicePixelRatio and loads visible tiles with LRU cache and prefetch);
  - `PdfRenderer` (pdf.js page render at the viewport scale, text layer);
  - `VideoRenderer` (`<video>` + `requestVideoFrameCallback`);
  - `WaveformRenderer`;
  - `ModelRenderer` (P2, three.js).
- **Annotation layer:** one SVG over the stage, drawn in **page units** (`viewBox="0 0 W H"`, W×H = page size in px or pt) and transformed by the viewport matrix. Stored geometry is normalized (x ∈ [0,1] of width, y ∈ [0,1] of height) and scaled to page units at draw time. Shapes are resolution-independent and rendition-independent (ADR 0009).
- **Geometry model** (`shared/geometry.ts`):
  - anchors `{page, x, y}` with x, y in [0, 1];
  - shapes `{type, points[], strokeWidthRel}`;
  - time `{frameStart, frameEnd}` for video (integer frames, rational fps) or `{msStart, msEnd}` for audio.
  - Frame ↔ time conversion uses rational fps (`fps_num/fps_den`). Display supports SMPTE non-drop and drop-frame (29.97/59.94).
- **Compare** mounts two Stages that share one Viewport (synchronized) or composes them into one (overlay, swipe, difference).
- **Performance budget:** 60 fps pan/zoom on a 2020 laptop. Annotation layer re-render limited to dirty shapes. Tiles decoded off the main thread (`createImageBitmap`).

### 8.8 Realtime events

Envelope identical to Chat: `{type, seq, data}`, with `GET /api/v1/sync?since=` after reconnect.

- **Server → client:**
  - `proof.created|updated|deleted`, `version.created`, `render.progress|ready|failed`;
  - `thread.created|updated|resolved|reopened`, `comment.created|updated|deleted`, `reaction.added|removed`;
  - `decision.created`, `stage.started|completed`, `proof.status_changed|locked|unlocked`;
  - `participant.added|removed`, `presence.viewing` (proofId, versionId, principals);
  - `follow.state` (P1 follow-along), `notification`.
- **Client → server:** `presence.view` (proofId, versionId), `follow.broadcast` (P1: viewport, page, frame; presenter only), `typing` (threadId).
- **Subscriptions:** a socket subscribes to project-level and proof-level channels it's authorized for. Guests can only subscribe to their scoped proofs.

### 8.9 Workflow engine

- A **pure state machine** in `shared/workflow.ts`: `next(state, event) → {state, effects[]}`.
  - **Events:** `start`, `version_uploaded`, `decision`, `deadline_passed`, `participant_removed`, `skip_stage`, `unlock`.
  - **Effects:** `notify`, `schedule_reminder`, `lock`, `post_to_chat`, `emit_webhook`.
  - The server applies effects in the same transaction where possible and enqueues the rest.
- **Stage outcome rules:**
  - **all:** every reviewer decided and none chose *changes required*;
  - **any:** the first approve-type decision;
  - **decision_maker:** that person's decision;
  - **quorum N:** N approve-type decisions.
  - *Changes required* from anyone with authority under the rule ends the stage with that outcome. *Not relevant* removes the reviewer from the denominator.
- Status derivation is a pure function of stage outcomes, so the list view never disagrees with the proof view.

### 8.10 Search

Reuse Chat's `SearchProvider` pattern: SQLite FTS5 virtual tables kept in sync by triggers, or a Postgres generated `tsvector` with a GIN index. Indexed: proof name and description, comment bodies (internal comments indexed but filtered by visibility at query time), and PDF text layers (per page, enabling "jump to page"). Results are always filtered by `permissions.ts` predicates in SQL.

### 8.11 Configuration

Env-first, Zod-validated, fail-fast (via `core-config`).

- **Required in production:** `OPROOF_PUBLIC_URL`.
- **Defaults:** `OPROOF_DATA_DIR` (`./data`), `OPROOF_SECRET` (generated and persisted if absent, with a warning), `OPROOF_SOURCE_URL` (AGPL §13 link).
- **Content isolation:** `OPROOF_CONTENT_URL` (optional separate origin; required for F-10).
- **Limits:** `OPROOF_MAX_UPLOAD_MB` (5120), `OPROOF_RENDER_CONCURRENCY`, `OPROOF_RENDER_TIMEOUT_S` (120), `OPROOF_RENDER_MEMORY_MB` (1024), `OPROOF_MAX_INPUT_MP` (268), `OPROOF_MAX_PDF_PAGES` (500).
- **Render mode:** `OPROOF_RENDER_MODE` = `inline` (child processes, default) or `container`.
- **Optional binaries:** `OPROOF_FFMPEG_PATH`, `OPROOF_LIBREOFFICE_PATH`, `OPROOF_GS_PATH`.
- **Shared, unprefixed:** `DATABASE_URL`, `S3_*`, `SMTP_*`, `OIDC_*`, `VAPID_*`.
- Org-level settings (in the DB, edited in the admin console): default workflow, guest policies, watermark, retention, IP retention days, decision-guard behaviour.

## 9. Import and migration

All importers convert into the neutral model, `core-migrate` writes it, and every run gets preview, report and undo. This is the same shape as Chat's `migration/model.ts` → `engine.ts`.

| Source                   | Documented API (verify against live docs at build time)                                                                                                                  | Auth (customer-owned)                                                     | Notes                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Folder / zip archive     | n/a                                                                                                                                                                      | n/a                                                                       | Path → project/folder mapping preview; version grouping by filename patterns, editable before run                                                                                                                             |
| Ziflow                   | Public REST API, reference at `api-docs.ziflow.com`, base `https://api.ziflow.io/v1`                                                                                     | API key created by the customer's account admin                           | Proofs, versions, comments + replies with positions, reviewers, decisions (imported as historical decision records flagged `imported`)                                                                                         |
| Filestage                | Public API, reference at `developers.filestage.io`, base `https://api.filestage.io/ext/v1/`                                                                              | API key from the customer's team settings (plan-dependent availability)   | Projects, files, versions, comments, reviewers, approvals                                                                                                                                                                       |
| Frame.io (V4 accounts)   | Frame.io V4 REST API via Adobe Developer Console, reference at `developer.adobe.com/frameio`                                                                             | OAuth through the customer's own Adobe Developer Console project          | Files, version stacks, comments incl. annotations. V4 comment `timestamp` is a **framestamp starting at 1**: convert to 0-based frame index. Respect per-endpoint limits (e.g. 100 calls/min on comment listing at time of writing) |

Rules:

1. Every importer file starts with a comment citing the vendor doc URL and the date verified.
2. Recorded fixture responses (anonymized) back the tests. No live calls in CI.
3. Imported decisions are **historical**: marked `imported`, version hash computed from the imported file, the original timestamp preserved and the original reviewer stored as a guest snapshot.
4. Imported positions convert to normalized geometry. When the vendor's coordinate space is ambiguous, the importer fits the comment pin to the page and flags it `approximate` in the report rather than guessing silently.
5. Import UI copy uses vendor names nominatively ("Import from Ziflow"). No logos.

## 10. Onboarding and key flows

| Flow                       | Target                                                     | Design notes                                                                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Install → first proof      | < 5 min from `docker run`                                  | Wizard (owner, org, "what will you review most?"), sample project toggle on by default, land on the sample banner with the checklist open                                                                                |
| Send for review            | ≤ 3 clicks from a ready proof                              | "Send for review" → reviewers field (people, teams, emails; unknown emails become guests) → optional due date and decision maker → Send. Workflow picker only if more than one template exists                       |
| Guest first comment        | < 60 s from opening the email                              | Magic link → proof opens directly (no landing page), coach step 1 shows "Click anywhere to comment" → composer → done. Name asked once, prefilled from invite                                                        |
| Guest decision             | 1 click + confirm                                          | Sticky decision bar: "Your decision on v3" with four choices; open-comments guard; confirmation shows what happens next ("Ana will be notified")                                                                       |
| Creator works the feedback | Zero hunting                                               | "Open comments" list sorted by page/time, keyboard J/K to step, R to resolve, "Upload new version" CTA once all are resolved                                                                                             |
| New version                | Comments carry over intentionally                          | Upload → carry-forward sheet listing open threads (carry all / choose) → reviewers notified with "What changed" note                                                                                                     |
| Producer chases            | No manual reminders                                        | Due-date reminders auto-scheduled; overdue list on dashboard; "Nudge" button sends a templated reminder                                                                                                                  |

**Screen inventory for v1:**

- Sign-in
- Setup wizard
- Project list
- Project (folders + proofs grid/list)
- Proof viewer (image/PDF/video/audio variants)
- Compare
- Send-for-review sheet
- Workflow editor (P1)
- My reviews
- Search
- Activity
- Guest shell (viewer only)
- Share-link gate (password, identity)
- Admin: overview, users, guests, settings, storage, render queue, audit, import, export
- Settings: profile, notifications, tokens

Each screen ships with designed empty, loading, error, permission-denied and offline states (brand quality bar §7).

## 11. Suite integration

| Area          | Behaviour                                                                                                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Brand         | Tokens and names from `@opensuite/brand`; product glyph in nav; same shell as Chat                                                                                                                                                           |
| Identity      | Same OIDC IdP as Chat recommended; same email = same person across products (no shared DB)                                                                                                                                                   |
| Chat          | P0: per-project Chat incoming-webhook URL (stored encrypted); messages for review requested, decisions, approvals, overdue; links are canonical proof URLs (permission-checked). P1: Chat slash command → `POST /api/v1/integrations/chat/command` |
| Webhooks      | Suite envelope and `X-Suite-Signature` scheme (SUITE-PLAN §6)                                                                                                                                                                                |
| Export family | `oproof-export` JSONL + `files/`; documented in `products/proof/docs/export-format.md`                                                                                                                                                       |
| CLI family    | `oproof` = core commands + `upload`, `render --rebuild`, `proofs list`, `import`, `doctor`                                                                                                                                                   |

## 12. Deployment and operations

| Path                                                                                                                       | Audience                       |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `docker run -p 8081:8081 -v oproof:/data ghcr.io/ck42bb/oproof`                                                            | Fastest start                  |
| `deploy/proof/compose/docker-compose.yml`: app + Caddy (auto-HTTPS) + optional content origin                              | Recommended small-team setup   |
| `deploy/proof/compose/docker-compose.full.yml`: app + **isolated renderer** (no network, read-only FS) + Postgres + MinIO + Caddy with two hostnames (app, content) | Production / larger teams |
| `deploy/suite/docker-compose.yml`: Chat + Proof behind one Caddy                                                           | Suite users                    |
| Bare metal: `pnpm install && pnpm build && node products/proof/server/dist/index.js`                                      | Forkers                        |

- **Built-in jobs:** renders, reminders, digests, retention, partial-upload GC, session cleanup, guest-session expiry.
- **Optional binaries:** documented recipes for supplying ffmpeg (LGPL build), LibreOffice and Ghostscript via a derived image (`FROM ghcr.io/ck42bb/oproof` + package install). Licensing responsibility for that derived image is stated plainly in the admin guide.

## 13. Architecture decisions to accept before M1

- **ADR 0007 — Render isolation.** Every parser runs in a resource-capped child process. Production compose runs renderers in a separate no-network container. Renditions are regenerable cache. *Rejected:* rendering in request handlers; a third-party render SaaS.
- **ADR 0008 — Codec policy: browsers decode, admins opt in to ffmpeg.**
  - The default image contains no video/audio decoders or encoders.
  - Video and audio derivatives are produced client-side from the browser's licensed decoders.
  - Server transcoding is available only with an admin-supplied ffmpeg, producing VP9/Opus WebM.
  - *Consequence:* formats a browser can't play need ffmpeg; the UI says so precisely.
- **ADR 0009 — Normalized annotation geometry.**
  - Anchors and shapes are stored in page- or frame-normalized coordinates with integer frames and rational fps.
  - This enables any-resolution rendering, compare overlays and carry-forward without reprojection.
  - *Consequence:* rotated or cropped new versions misalign carried comments. They are flagged "position may have changed" when the page aspect ratio differs by more than 1%.
- **ADR 0010 — External reviewer identity.**
  - Guests are a separate principal type, identified by verified email via magic link.
  - Guests don't count as users, can't sign in globally and are scoped per proof or share link.
  - Decisions by unverified identities are impossible.
  - *Rejected:* forcing client accounts; anonymous decisions.

## 14. Milestones

Each milestone ends with: CI green (typecheck, lint, unit, integration, e2e, license gate, `brand-check`), docs updated, `docs/suite/STATUS.md` updated, and screenshots regenerated.

| Milestone                         | Contents                                                                                                                                                                                                                                       | Exit criteria                                                                                                                                                                         | Skills to load                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **M0 Foundation on core**         | `products/proof` scaffold; core extraction of config, db, ids, errors, auth (with Chat switched over); setup wizard; shell UI with brand tokens; health endpoints; Dockerfile                                                                     | `oproof` boots, owner signs in with password and OIDC; Chat full suite still green; image builds                                                                                      | suite-core-conventions, suite-rename-migration, suite-brand                                        |
| **M1 Proof core**                 | Projects, folders, proofs, versions; tus uploads; render worker + image, SVG and PDF renderers; viewer (tiles, pdf.js, zoom/pan/pages, canvas backgrounds); annotations (pin, rect, ellipse, arrow, freehand, highlight); threads, replies, resolve, visibility; realtime | Two internal users comment on a 40 MP image and a 30-page PDF in real time; carry-forward works across 3 versions; renderer fuzz test (corpus of 200 malformed files) has no crash of the main process | proof-rendering-pipeline, proof-viewer-annotation, suite-core-conventions                          |
| **M2 Review loop**                | Guests, magic links, share links, guest shell + coach; decisions with single-stage rules; decision records; notifications (in-app, email, push); My reviews; compare side-by-side, overlay and swipe; Chat webhook posts                          | An external reviewer on a phone, with no account, comments and approves within 60 s of opening the email; the decision record shows the version hash; nothing internal leaks (automated guest-leak test suite) | proof-external-review-security, proof-workflow-decisions, proof-viewer-annotation, suite-onboarding-ux |
| **M3 Media**                      | Video and audio: client derivatives, frame-accurate comments and ranges, timecode, J/K/L, waveform; PSD and AI; optional ffmpeg path with proxies; codec error UX                                                                               | Frame-accurate test: comments on frames 0, 1, 1,799 of a 29.97 fps drop-frame clip and a 23.976 clip land on the identical frame in Chromium, Firefox and Safari                      | proof-video-audio-review, proof-rendering-pipeline                                                 |
| **M4 Workflow and compliance**    | Multi-stage workflows and templates, reminders, escalation, lock/unlock, on-behalf decisions; approval certificate PDF; audit; search; labels; activity; retention; export; backup/restore; `doctor`                                               | Admin checklist in the admin guide passes on a fresh VPS; an export re-imports into a clean instance with identical decision records                                                  | proof-workflow-decisions, suite-core-conventions                                                   |
| **M5 Integrations and import**    | API tokens, scopes, webhooks, OpenAPI docs, CLI upload; archive import; Ziflow, Filestage and Frame.io importers with preview, report and undo; Chat slash command                                                                                | Example CI script uploads a version via CLI; each importer passes on recorded fixtures; undo restores a clean state                                                                   | proof-importers, suite-core-conventions                                                            |
| **M6 Release 1.0**                | Onboarding polish and sample project; PWA; a11y audit; security review (renderer fuzzing, guest-leak, content-origin tests); docs (user, reviewer, admin, API, migration, forking); signed images + SBOM                                         | 3 external testers install from docs alone; SCRIB3 runs a 2-week live pilot on real client work with zero blocking issues; tagged `proof-v1.0.0`                                     | suite-onboarding-ux, suite-brand, all proof-* for review                                           |

## 15. Success metrics

- **Time to first external review** after `docker run`: under 5 minutes.
- **Guest time to first comment** from opening the email: under 60 s (median, measured in usability tests with 5 non-technical reviewers).
- **Zero internal-data leaks** to guests (automated suite plus manual pen-test).
- **Render reliability:** 99% of real-world pilot uploads render on first attempt, or fail with an actionable message.
- **Adoption:** the SCRIB3 pilot replaces a paid proofing tool for 30 days; 25 orgs self-report production use within 12 months.
- **Zero** license-compliance or IP issues raised.

## 16. Risks and mitigations

| Risk                                                                    | Mitigation                                                                                                                                                            |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Malicious files exploit parsers                                         | ADR 0007 isolation; limits; fuzz corpus in CI; renderer container without network; dependency updates via Dependabot with cooldown                                   |
| Browser frame-accuracy differences                                      | `requestVideoFrameCallback` + `mediaTime`; seek to frame centre; cross-browser test matrix in M3; display the frame number with every timecode                        |
| Client-side derivatives fail on low-end devices                         | Lazy, resumable, segment-based; fall back to poster-only; admin can enable ffmpeg                                                                                     |
| Clients refuse email verification friction                              | Magic link *is* verification; share links with view/comment-only don't need a code; decisions always require one                                                     |
| Scope creep into DAM / project management                               | Non-goals list; suite products own those domains                                                                                                                      |
| Importer breakage when vendors change APIs                              | Fixture-based tests, versioned source adapters, clear "verified on <date>" headers, import is P1 and not a launch blocker                                             |
| Storage growth from video                                               | Quotas, rendition purge for archived projects, S3 option, `doctor` storage report                                                                                     |
| Naming / trademark conflicts                                            | Clearance gate in SUITE-PLAN §1; all names resolve from `brand.json`                                                                                                  |

## 17. Open questions

1. Should guests see previous versions by default? (Proposed: yes, configurable per project.)
2. Should the default workflow require a decision maker, or treat "all reviewers" as the rule? (Proposed: "all reviewers", with an optional decision maker.)
3. Is the IP address on decision records on by default? (Proposed: on, with retention-based truncation; disclosed in the guest privacy notice.)
4. Annotated-PDF export (A-13): P1, or pull into v1.0 for agencies that send PDFs to print vendors?
5. Should the first-viewer client derivative run for guests if no internal user opens the proof first? (Proposed: no; the uploader's browser generates derivatives at upload time, so this rarely matters.)

---

## Appendix A — Approval certificate contents (D-8)

**Header block:**

- org name (from settings) and suite/product name from `brand.json`;
- proof name, project, client;
- certificate ID (ULID) and generated-at time (UTC and org timezone).

**For each version reviewed:**

- version number, original filename, size, SHA-256;
- uploaded by and when;
- a thumbnail of page 1 or the poster frame.

**Stage history:** stage name, rule, start, completion and outcome.

**Decisions table:** reviewer, identity type (user / verified guest), email, decision, note, time, IP (if retained), open comments at decision time, and "recorded on behalf" details where applicable.

**Footer:**

- "This document records decisions made in <product name>. It is not an electronic signature."
- A verification line: anyone with access can open `/<verify>/<certificateId>` to see the same record live.

## Appendix B — Decision guard copy (D-11)

> **There are 3 open comments on this version.**
> Approving now means you accept the version as it is. You can still add comments after approving.
> [Approve anyway] [Review open comments]
