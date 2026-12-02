# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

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
