# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Search, labels and retention in the web app (milestone M4):
  - **Quick switcher:** Ctrl/⌘-K on every page (and a search button in the menu) finds projects by name and proofs, comments and PDF text as you type; Enter opens the result, a comment with its conversation selected, PDF text on its page. Listed under `?`.
  - **Search page** (`/search`): up to 50 results with kind, project › proof, version, page or comment number, matching words highlighted, and a project filter.
  - **Labels:** admins create, rename, recolor and delete them (Administration → Labels); proof cards show them (dot and name), project pages filter by them, and the file information panel lets contributors set them.
  - **Certificate verification page** (`/verify/<id>`): the live record (versions with SHA-256, stages, decisions including on-behalf and imported ones) and whether it still matches the certificate, with the PDF to download.
  - **Administration → Reviews:** the default workflow template, default reminders, and the list of workflow templates (start on upload, delete). **Administration → Retention:** auto-archive, preview removal, deletion of archived projects (confirmed) and IP shortening.
  - **Project settings:** the project's default workflow template and, for org admins, legal hold.
  - Previews removed by retention and "due soon" reminders have their own icon and wording.

- Backups and data portability (milestone M4):
  - `oproof backup --out FILE [--no-renditions]`: the whole instance (every table as JSON Lines, every stored file) in one `.tar.gz` from a consistent snapshot, while the server runs. Independent of the database, with a manifest and `SHA256SUMS`. Previews can be left out; they're a cache. The generated secret is included, with a warning.
  - `oproof restore FILE [--force]`: into an empty instance only (`--force` erases it first); checks every checksum first, refuses backups from newer versions, restores older backups into newer builds, and moves SQLite to PostgreSQL and back.
  - `oproof export --out FILE [--project ID]...` and `oproof import FILE`: projects with originals, comments, review stages and decision records in a documented neutral format ([export format](docs/export-format.md)), with no passwords, tokens, sessions or share links. People are matched by email; unknown people become deactivated accounts. Decision records re-import identically.
  - An admin checklist in the admin guide, and `scripts/admin-checklist.sh`, which CI runs against the Docker image.

- Compare (milestone M4):
  - **Difference** mode: a per-pixel heatmap of what changed between two versions of an image or PDF page, computed in the browser at preview resolution (in a worker), with a sensitivity control, a plain-language summary announced to screen readers, and a list of changed areas that zooms to each one.
  - **Text changes** mode for PDFs: a word-by-word comparison of each page's text, with removed words struck through on the older version, added words underlined on the newer one, and a list of changes per page, including added and removed pages.
- Video, audio and PSD review (milestone M3):
  - Video (MP4, MOV, M4V, WebM) and audio (MP3, M4A, AAC, WAV, OGG, Opus, FLAC). Browsers decode; the uploader's browser prepares the poster, scrub thumbnails, waveform and metadata (ADR 0008). An optional, admin-supplied ffmpeg (`OPROOF_FFMPEG_PATH`) prepares them on the server instead and makes VP9/Opus WebM copies of formats browsers can't play.
  - Frame-accurate playback (requestVideoFrameCallback), comments on a frame or a range, shapes that belong to their frame, rational frame rates, SMPTE timecode with drop-frame from the file's timecode track, J/K/L shuttle, frame steps, in/out loop, timeline markers and scrub thumbnails, zoomable audio waveform, a time display preference.
  - Timed comments carry to new versions, clamped and flagged when the frame rate or length changed.
  - Photoshop files (.psd, .psb) from their flattened image, with a clear message when it's missing.
  - `GET /versions/:id/play` and the derivatives API; `frames`/`ms` anchors on threads.
  - Policies the PRD doesn't settle are in ADR 0013 (proposed).
- Review loop (milestone M2):
  - **Send for review** to teammates or any email address; unknown emails become guests. Rules: everyone, any one, decision maker only, or a number of approvals; optional due date and message.
  - **Guests** review without an account: a single-use sign-in link opens the proof directly, with three short first-visit tips; "Reviewing as … Not you?"; request your own invitation. Guests never see internal comments or hidden teammates. A 6-digit email code confirms identity before deciding when the confirmation is older than 24 hours.
  - **Share links** for proofs and folders, with comment, decide and download permissions, password, end date, visit counts, and immediate turn-off.
  - **Decisions:** Approved, Approved with changes, Changes required, Not relevant, with a note; a confirmation when approving over open comments; status derived from the review and shown with icon and label; an append-only **decision record** with the version's SHA-256, time, open comments, and (for staff) email and IP. A new version reopens the review. Locked proofs and unlock with a reason.
  - **Notifications:** a bell with mentions, replies, review requests, decisions, approvals and new versions; email (immediate for review requests and mentions, digest for the rest, quiet hours); Web Push on your devices; follow proofs; **My reviews** lists what waits for your decision, overdue first.
  - **Mentions** in comments.
  - **Compare** two versions side by side (synchronized), as an overlay with opacity, or with a swipe divider.
  - **OpenChat** posts for review requests, changes required and approvals (per project, set by org admins).
  - The guest-leak test suite: every API endpoint is crawled as six kinds of guest on every change.
- `oproof seed-demo`: a fictional design studio with original demo artwork to explore an empty instance. `pnpm screenshots` and `pnpm marketing` regenerate the documentation images from it. New feature tour and user guide.
- Proof core (milestone M1):
  - **Projects** with members (manager, contributor, viewer), nested folders, archive and delete.
  - **Uploads** by button, drag-and-drop or paste; resumable (tus) with pause and resume; SHA-256 recorded for every version and identical files flagged.
  - **Formats:** JPEG, PNG, WebP, GIF, TIFF (multi-page), AVIF, SVG, PDF and .ai files saved with PDF compatibility. Files are checked by content, then prepared in isolated, resource-limited workers. Large images get Deep Zoom tiles.
  - **Viewer:** zoom from fit to 3,200% with pinch, scroll and keyboard; neutral, dark, black, white or checkerboard backgrounds; vector PDF pages; page strip; minimap; color and file information; focus mode.
  - **Comments:** pin, rectangle, ellipse, arrow, freehand and PDF text highlight, or general comments; replies, edits with history, deletion markers, resolve and reopen; internal-only comments; 8 annotation colors; keyboard placement with a crosshair; a full list equivalent of the canvas; live updates for everyone in the project.
  - **Versions:** upload a new version from the viewer; open comments carry forward at the same spots, flagged when a page changed shape; keep, resolve or leave each one behind.
  - `oproof render --rebuild`, and renderer checks in `oproof doctor`.
- Foundation (milestone M0): first-run setup wizard that asks what your team reviews most and sets the default viewer background; email and password sign-in; invites (email-bound or open, with domain restrictions); TOTP two-factor sign-in with recovery codes, which an organization can require (enforced by the server, not only the web app); session management; OpenID Connect single sign-on with PKCE; admin console for people, invites, organization settings and the audit log; light, dark and compact themes; a layout that works at 360 px.
- `oproof` CLI: `migrate`, `create-admin`, `reset-password`, `doctor`.
- REST API with a generated OpenAPI 3.1 document at `/api/v1/openapi.json`, and a WebSocket endpoint at `/api/v1/ws`.
- Container image, Docker Compose setup with Caddy, health (`/healthz`) and readiness (`/readyz`) endpoints.
- Brand corpus with generated design tokens and a `brand:check` lint that fails on color literals, hard-coded product names, banned words and low-contrast status colors.

### Changed

- Preview, tile and original-file requests no longer count against the general per-IP request limit (a deep-zoom session loads hundreds of tiles a minute).

### Security

- Outbound requests (the OpenChat webhook) now also block private and loopback addresses written in IPv6 forms that embed an IPv4 address (for example `::ffff:7f00:1`, NAT64 and 6to4), and treat anything that isn't a valid IP address as blocked. Covered by new property-based tests.
- Upgraded ws to 8.23.4 (via @fastify/websocket), fixing four high-severity denial-of-service advisories in WebSocket frame parsing and decompression.
- Upgraded nodemailer to 11.4.1. It reads email addresses strictly, so a malformed address can no longer be taken as one at another domain, and it fixes advisories about SMTP connection URLs (GHSA-7pv9-32cg-2c45). Here, the SMTP URL only comes from the server's environment. A sender address (`SMTP_FROM`) that isn't a valid email address now makes sending fail instead of going out with an empty return path.
- Pinned glob to 15.0.14 or later (via @fastify/static), fixing ignore-pattern bypass advisories, and minimatch to 11.0.25 or later (via eslint).
