# API

This page shows how to call OpenProof from scripts, CI and other tools. The web app uses the same API, so everything it does is available here.

- **Base URL:** `https://<your domain>/api/v1`
- **Reference:** `GET /api/v1/openapi.json` (OpenAPI 3.1, generated from the route definitions, so it's always current).
- **Realtime:** WebSocket at `/api/v1/ws`. See [realtime.md](realtime.md).

## Authentication

- **Browser sessions** use an `HttpOnly` cookie. Every non-GET request with a session cookie must send `X-Suite-CSRF: 1`; requests without it get `403 csrf`.
- **API tokens** (`Authorization: Bearer <token>`) for scripts, CI and bots. Create one in **Your account → API tokens** (it acts as you) or, for a bot account, in **Administration → Integrations**. Token requests don't need the CSRF header.

### Token scopes

A token can do only what its scopes allow, and never more than its owner. Each operation in the OpenAPI document says which scope it needs (`x-token-scope`).

| Scope             | Allows                                                                    |
| ----------------- | ------------------------------------------------------------------------- |
| `proofs:read`     | Reading projects, folders, proofs, versions, comments, files and previews |
| `proofs:write`    | The above, plus creating and changing projects, proofs and uploads        |
| `comments:write`  | Commenting, replying, resolving, carrying comments forward                |
| `decisions:read`  | Reading decisions and approval certificates                               |
| `decisions:write` | The above, plus recording decisions (also on someone's behalf)            |
| `admin`           | Administration routes (people's tokens only; bots never get it)           |

Account routes (password, two-factor sign-in, sessions, tokens, your profile, push) can't be called with a token; they answer `403`.

## Errors

Errors are JSON: `{ "error": "<code>", "message": "<human-readable text>", "details": … }`.

| Status | `error`                                                                | Meaning                                                                                         |
| ------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 400    | `bad_request`                                                          | Validation failed; `details` holds the Zod issues                                               |
| 401    | `unauthorized`, `invalid_credentials`, `totp_required`, `totp_invalid` | Sign in, or supply a 2FA code                                                                   |
| 403    | `forbidden`, `csrf`, `totp_setup_required`, `deactivated`, `sso_only`  | Not allowed                                                                                     |
| 404    | `not_found`                                                            | Doesn't exist, **or you can't see it**. OpenProof never confirms that a hidden resource exists. |
| 409    | `conflict`                                                             | For example, setup already done                                                                 |
| 429    | `rate_limited`                                                         | Too many attempts; wait and retry                                                               |

## Uploads (tus)

Files go up over the [tus 1.0.0](https://tus.io/protocols/resumable-upload) resumable protocol at `/api/v1/uploads`, with the creation and termination extensions. Any tus client works; send the CSRF header with cookie sessions.

1. `POST /api/v1/uploads` with `Upload-Length` and `Upload-Metadata` (base64 values): `filename`, and either `projectId` (optionally `folderId`) for a new proof or `proofId` (optionally `note`) for a new version. Accepted: JPEG, PNG, WebP, GIF, TIFF, AVIF, SVG, PDF, and .ai files saved with PDF compatibility. The response's `Location` is the upload URL.
2. `PATCH <upload URL>` with `Upload-Offset` and `Content-Type: application/offset+octet-stream`. Send it in one request or in chunks. After a dropped connection, `HEAD <upload URL>` returns the `Upload-Offset` to resume from.
3. When the last byte arrives, the server checks the real file type from its contents, records the SHA-256 and queues it for preparation. `GET <upload URL>` then returns `{ proofId, versionId, versionNumber, duplicateOf }`. `duplicateOf` is the number of an existing version with identical bytes (a warning, not an error). A file whose contents aren't a supported type gets `422` with an explanation.

Unfinished uploads are removed after 24 hours.

## Files

- `GET /versions/:id/source` downloads the original (always as an attachment, with `Range` support).
- Preview, thumbnail, Deep Zoom and text-layer URLs come from `version.pages[]`. They're immutable and private; cache them.
- `GET /versions/:id/play` streams a video or audio original inline with `Range` support. It needs view access only (playing isn't downloading).

## Video and audio

The server ships no media decoders (ADR 0008). A new video or audio version goes to `renderStatus: "needs_client"`, and a browser of anyone internal who can see it prepares the previews:

1. `PUT /versions/:id/derivatives/:rev/:name` with the raw file as the body. `:rev` is a new ULID you choose; `:name` is `poster.webp|jpg`, `sprite-<n>.webp|jpg` or `peaks.json`. Plans (how many thumbnails, sheet sizes, waveform resolution) are in `@opensuite/proof-shared` `media.ts`.
2. `POST /versions/:id/derivatives` `{ rev, media: { durationMs, hasVideo, hasAudio, width, height, fpsNum, fpsDen, frameCount?, dropFrame, startTimecode, vfr, videoCodec, audioCodec, rotation }, poster, imageFormat, spriteCount, peaks }` checks everything and makes the version ready. Or send `{ unplayable: { codec } }` when this browser can't decode the file.

Then `version.media` describes the file (rational frame rate, frame count, start timecode, drop-frame) and `version.mediaAssets` holds the poster, scrub sheets, peaks and, with an admin's ffmpeg, a VP9/Opus WebM `proxy`.

Comments take a time anchor: `POST /versions/:id/threads` with `frames: { start, end }` (video, integer frames, inclusive; `start = end` for one frame) or `ms: { start, end }` (audio and variable-frame-rate video). They come back on `thread.frames` / `thread.ms`.

## Review loop

- `POST /proofs/:id/review` sends a proof for review: `{ reviewers: [{ userId } | { email, name? }], rule, quorumN?, dueAt?, message? }`. Unknown emails become guests. When the server can't send email, the response's `links` holds a sign-in link per guest to send by hand.
- `GET /proofs/:id/review` is the review as the caller sees it, including `me.blocker` (why you can't decide now, or `null`) and your capabilities.
- `POST /proofs/:id/decisions` `{ versionId, decision, note?, confirmOpenComments? }`. Approving while comments are open returns `409 open_comments` with `details.count`; send the count back as `confirmOpenComments` to confirm. Deciding on an older version returns `409 stale_version`.
- `GET /proofs/:id/decisions` is the append-only decision record (internal callers see email, IP and browser).
- `POST /share-links`, `PATCH /share-links/:id` (`{ revoked: true }` turns a link off), `GET /share-links/:id/events`.
- `GET /me/reviews`, `GET /notifications`, `POST /notifications/read`, `PUT /proofs/:id/follow`, `POST /push/subscribe`.

## Workflows and compliance (M4)

- **Stages:** `POST /proofs/:id/review` also takes `stages: [{ id?, name, rule, quorumN?, deadlineHours?, autoStart, lockOnApprove, reminders?, reviewers }]` and `onNewVersion` (`restart_stage` | `restart_all` | `continue`). `PUT /proofs/:id/workflow` changes stages without starting (stages that have started must come first, in order, with their `id`). `POST /proofs/:id/stages/:stageId/start` starts a waiting stage; `POST /proofs/:id/stages/:stageId/skip` skips one. `GET /proofs/:id/review` returns `stages` and each participant's `stagePosition`.
- **Templates:** `GET|POST /workflow-templates` (`projectId: null` is an org template, for admins), `GET|PATCH|DELETE /workflow-templates/:id`, `POST /proofs/:id/workflow/apply { templateId }`. Defaults: `PATCH /projects/:id { defaultTemplateId }`, `PATCH /admin/settings { defaultTemplateId }`.
- **Decisions on someone's behalf:** `POST /proofs/:id/decisions/on-behalf { principalType, principalId, versionId, decision, note?, reason, confirmOpenComments? }`. Records carry `recordedBy`, `onBehalfReason` and `imported`.
- **Locks:** `POST /proofs/:id/lock { reason? }` (approved proofs, project managers), `POST /proofs/:id/unlock { reason }`.
- **Certificates:** `POST /proofs/:id/certificates { versionId? }` returns the record (`CertificateRecord`); `GET /proofs/:id/certificates`; `GET /certificates/:id` (live record and `matches`); `GET /certificates/:id/pdf`.
- **Activity:** `GET /proofs/:id/activity?before=&limit=` (internal people).
- **Search:** `GET /search?q=&projectId=&limit=` returns `{ items: SearchHit[] }`: proofs, comments and PDF pages (`page` is 0-based) with a snippet and the matched ranges.
- **Labels:** `GET|POST /labels`, `PATCH|DELETE /labels/:id` (admins), `PUT /proofs/:id/labels { labelIds }`; proofs carry `labels`.
- **Retention and reminders** are org settings (`PATCH /admin/settings`: `reminders`, `archiveAfterDays`, `purgeRenditionsAfterDays`, `deleteArchivedAfterDays`, `ipRetentionDays`); `PATCH /projects/:id { legalHold }` (org admins).
- **Metrics:** with `OPROOF_METRICS=true`, `GET /metrics` (outside `/api/v1`) serves Prometheus text; send `Authorization: Bearer <OPROOF_METRICS_TOKEN>` when a token is set.

## Integrations and import (M5)

- **Tokens:** `GET|POST /tokens`, `DELETE /tokens/:id`. **Bots** (admins): `GET|POST /bots`, `PATCH /bots/:id`, `POST /bots/:id/tokens`.
- **Webhooks** (admins): `GET|POST /webhooks`, `PATCH|DELETE /webhooks/:id`, `POST /webhooks/:id/test`, `POST /webhooks/:id/rotate`, `GET /webhooks/:id/deliveries`, `POST /webhooks/:id/deliveries/:deliveryId/retry`. Events and signatures: [webhooks.md](webhooks.md).
- **Chat `/proof`:** `GET|PUT /integrations/chat` (admins), `POST /integrations/chat/command` (called by Chat, signed), `GET|POST|DELETE /integrations/chat/link`.
- **Import** (admins): `POST /imports/archive` (the .zip as the raw body, `Content-Type: application/zip`, `?name=`), `POST /imports { source, credential, … }` (`GET /imports/sources` lists the services), `GET /imports`, `GET|PATCH|DELETE /imports/:id`, `POST /imports/:id/run`, `POST /imports/:id/undo`. An import goes `preparing → ready` (read `preview`), then `running → done` (read `report`). See [migration.md](../migration.md).

### Upload from CI

The CLI uploads with a token and needs no data directory:

```sh
export OPROOF_URL=https://proof.example.com OPROOF_TOKEN=oproof_…   # a proofs:write token
oproof upload build/banner.png --project <projectId> --match-name "Spring banner" \
  --note "Build 142 (3f2c1ab)" --wait --json
```

`--match-name` adds a version to the proof of that name in the project (or creates it). `--wait` waits for the preview and exits with code 2 if it failed. `examples/ci-upload.sh` is a ready-made CI step.

### Guests

Routes that guests can call are marked `x-guests: true` in the OpenAPI document. Guests authenticate with a guest session cookie from `POST /guest/redeem { code }` (the code from `/r/<proofId>#k=<code>`) or `POST /share/open { token, password? }`. `GET /guest/me` says who the session is and which proofs it can open; `POST /guest/identify` and `POST /guest/verify` confirm an email with a 6-digit code. Everything else answers `401` to guests, and anything outside their scope is `404`.

## Example

```sh
# Public server information
curl -s https://proof.example.com/api/v1/info

# Projects you can see, with an API token
curl -s -H "Authorization: Bearer $OPROOF_TOKEN" https://proof.example.com/api/v1/projects
```
