<p align="center">
  <img src="docs/images/marketing/hero.png" alt="OpenProof: creative review you own" width="100%">
</p>

<h1 align="center">OpenProof</h1>

<p align="center">
  <strong>Self-hosted, open-source creative review and approval for teams of up to ~200 people.</strong><br>
  Upload artwork, comment on the exact spot, and keep every version and conversation in one container you own.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/CK42BB/open-proof/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/CK42BB/open-proof/actions/workflows/ci.yml/badge.svg"></a>
</p>

> **Status: early preview (milestone M5).** Projects, uploads, the viewer, comments, versions, external reviewers, multi-stage approvals with a decision record and certificates, notifications, compare with difference views, frame-accurate video and audio review, search, labels, retention, backup and export, scoped API tokens, webhooks, CLI uploads from CI, and importing from a .zip or another review service all work today. Release 1.0 (M6) adds onboarding polish, an accessibility audit and a security review. See the [build plan](docs/PLAN.md) and [status](docs/STATUS.md).

---

## Why

Agencies, in-house creative teams and marketing departments send work out for review all day. Feedback ends up in email threads and screenshots, or in a proofing service priced per seat that keeps your approval history on its servers.

OpenProof is built to be:

- **Complete for small teams.** No paid tier and no features held back.
- **Easy for reviewers.** Click the artwork, write what should change. Clients review from a link on their phone, without an account.
- **Trustworthy as evidence.** Every version keeps its SHA-256, its uploader and its time, and every comment stays attached to the version it was made on.
- **Trivial to operate.** SQLite and local disk by default. Postgres, S3 and SMTP are optional.
- **Legally clean.** Original code, open formats, no bundled patent-encumbered codecs.

OpenProof is part of the Open Suite, a family of independent, self-hosted products that share a design language. Each one runs on its own.

## Features

|                      |                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Projects**         | Projects per client or campaign, nested folders, members with manager, contributor or viewer roles, archive                                                                                                                                                                                                                                                                     |
| **Uploads**          | Button, drag-and-drop or paste; resumable uploads that survive dropped connections; files checked by their contents; identical uploads flagged                                                                                                                                                                                                                                  |
| **Formats**          | JPEG, PNG, WebP, GIF, TIFF (multi-page), AVIF, SVG, PDF, .ai with PDF compatibility, .psd/.psb, video (MP4, MOV, WebM) and audio (MP3, M4A, WAV, OGG, FLAC)                                                                                                                                                                                                                     |
| **Viewer**           | Smooth zoom to 3,200% on 40-megapixel images (Deep Zoom tiles), vector PDF pages, page strip, minimap, neutral or checkerboard backgrounds, color and file information, focus mode                                                                                                                                                                                              |
| **Comments**         | Pins, rectangles, ellipses, arrows, freehand and PDF text highlights; replies, edits with history, resolve and reopen; internal-only comments; live updates for everyone in the project                                                                                                                                                                                         |
| **Review & approve** | Send for review to teammates or any email; guests review without an account; stages (Internal → Client → Legal) with their own reviewers, rules and deadlines, reusable templates, reminders and escalation; decisions recorded on someone's behalf; locks; an append-only decision record with each file's SHA-256 and a PDF approval certificate anyone on the team can check |
| **Sharing**          | Share links for proofs and folders with comment, decide and download permissions, passwords and end dates, turned off instantly; guests never see internal comments                                                                                                                                                                                                             |
| **Video & audio**    | Frame-accurate comments on frames and ranges, timecode (drop-frame), J/K/L, frame steps, loops, scrub thumbnails, waveforms; browsers decode, optional admin ffmpeg for other formats                                                                                                                                                                                           |
| **Compare**          | Two versions side by side (zoom and pan together), as an overlay with opacity, with a swipe divider, as a difference heatmap that lists what changed, or word by word for PDFs                                                                                                                                                                                                  |
| **Find**             | Search names, comments and PDF text; a quick switcher (Ctrl/⌘ K); labels; an activity timeline per proof                                                                                                                                                                                                                                                                        |
| **Notifications**    | Bell, email (instant for review requests and mentions, digest for the rest, quiet hours), notifications on your devices, My reviews, OpenChat posts                                                                                                                                                                                                                             |
| **Versions**         | Upload the next version from the viewer. Open comments follow it to the same spot, flagged when the page changed shape; keep, resolve or leave each one                                                                                                                                                                                                                         |
| **Accessibility**    | Place comments with the keyboard alone, a full comment list mirroring the canvas, screen-reader announcements, shortcuts (`?`) that can be turned off, light and dark themes, works on a phone                                                                                                                                                                                  |
| **Identity**         | Invites, OpenID Connect SSO (Microsoft Entra ID, Google Workspace, Okta, Keycloak, Authentik…), TOTP two-factor that admins can require, session management                                                                                                                                                                                                                     |
| **Admin & safety**   | Admin console, audit log, strict CSP, every uploaded file prepared in a separate, resource-limited worker, rate limits, `oproof doctor` health checks, retention with legal hold, optional Prometheus metrics                                                                                                                                                                   |
| **Your data**        | `oproof backup` and `restore` (also SQLite → PostgreSQL), `oproof export` and `import` in a documented format that keeps decision records identical                                                                                                                                                                                                                             |
| **Import**           | Bring projects in from a .zip of your folders (versions recognized by file name) or from Ziflow and Frame.io with your own credential; comments, authors and decisions kept; preview first, a report, and one-click undo                                                                                                                                                        |
| **API & automation** | REST API with an OpenAPI document, scoped API tokens and bot accounts, signed webhooks with retries, `oproof upload` for CI, realtime WebSocket events, standard tus uploads, and a `/proof` command for OpenChat                                                                                                                                                               |

## Screenshots

|                                                                                                                                                        |                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [![Viewer](docs/images/screenshots/viewer.png)](docs/features.md#1-comment-on-the-exact-spot)<br>**Comment on the exact spot**                         | [![Versions](docs/images/screenshots/versions.png)](docs/features.md#2-versions-that-remember)<br>**Open comments follow each version**                       |
| [![PDF](docs/images/screenshots/pdf.png)](docs/features.md#3-pdfs-and-large-images)<br>**Vector PDFs, page by page**                                   | [![Zoom](docs/images/screenshots/zoom.png)](docs/features.md#3-pdfs-and-large-images)<br>**Sharp at any zoom**                                                |
| [![Projects](docs/images/screenshots/project.png)](docs/features.md#4-projects-and-uploads)<br>**Projects, folders and uploads**                       | [![Dark mode](docs/images/screenshots/dark.png)](docs/features.md#more-screenshots)<br>**Dark mode, keyboard and mobile**                                     |
| [![Import](docs/images/screenshots/import.png)](docs/features.md#11-bring-your-history-connect-your-tools)<br>**Import with a preview, undo any time** | [![Integrations](docs/images/screenshots/integrations.png)](docs/features.md#11-bring-your-history-connect-your-tools)<br>**Tokens, bots, webhooks and chat** |

See the full **[feature tour](docs/features.md)**.

## Try the demo in 60 seconds

```sh
docker run -d --name oproof -p 8081:8081 -v oproof-data:/data \
  -e OPROOF_PUBLIC_URL=http://localhost:8081 ghcr.io/ck42bb/oproof:latest
docker exec -it oproof oproof seed-demo   # prints the demo login
```

Open http://localhost:8081 and sign in as `demo@harrowpine.example`. The demo is a fictional design studio with two fictional clients.

## Quick start

```sh
docker run -d --name oproof -p 8081:8081 -v oproof-data:/data \
  -e OPROOF_PUBLIC_URL=http://localhost:8081 ghcr.io/ck42bb/oproof:latest
```

Open http://localhost:8081. The setup wizard creates your organization and owner account.

For a real deployment with HTTPS, use [`deploy/compose`](deploy/compose) (OpenProof behind Caddy). The [getting started guide](docs/getting-started.md) walks through it in about five minutes.

### From source

Requires Node.js 22.13 or later and pnpm 10.

```sh
pnpm install
pnpm build
OPROOF_PUBLIC_URL=http://localhost:8081 pnpm start
```

## Development

```sh
pnpm install
pnpm dev          # API on :8081, web app with hot reload on http://localhost:5173
pnpm test         # unit + integration tests (set DATABASE_URL to run against Postgres)
pnpm test:fuzz    # malformed files through the render pipeline
pnpm build && pnpm e2e           # end-to-end tests in real browsers
pnpm build && pnpm screenshots   # regenerate the screenshots in docs/images
```

## Documentation

| Read this                                  | To                                                  |
| ------------------------------------------ | --------------------------------------------------- |
| [Getting started](docs/getting-started.md) | Install OpenProof and sign in for the first time    |
| [Feature tour](docs/features.md)           | See everything OpenProof does, with screenshots     |
| [User guide](docs/user-guide.md)           | Review files, comment, and upload new versions      |
| [Admin guide](docs/admin-guide.md)         | Configure, secure, back up and upgrade an instance  |
| [Moving to OpenProof](docs/migration.md)   | Import a .zip or another review service's projects  |
| [API](docs/api/README.md)                  | Automate OpenProof with the REST and WebSocket APIs |
| [Webhooks](docs/api/webhooks.md)           | Receive signed events in another system             |
| [Architecture](docs/architecture.md)       | Understand how the code is organized                |
| [Development](docs/development.md)         | Run the code, add a feature, write tests            |
| [Product requirements](docs/PRD.md)        | See the full scope and the decisions behind it      |
| [Build plan](docs/PLAN.md)                 | See what ships in each milestone                    |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: every commit is signed off (DCO), and every dependency must pass the AGPL license gate. Security issues go through [SECURITY.md](SECURITY.md), never public issues.

## License

[AGPL-3.0-only](LICENSE). If you run a modified version for others over a network, offer them your source (the About link uses `OPROOF_SOURCE_URL`). Third-party notices are in [NOTICE](NOTICE).
