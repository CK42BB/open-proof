# Admin guide

This page covers configuring, securing and maintaining an OpenProof instance.

## Configuration

OpenProof is configured with environment variables, validated at startup. A wrong value stops the server with a message naming the variable and an example. Product variables use the `OPROOF_` prefix; variables shared by every Open Suite product are unprefixed.

| Variable                                                 | Default                                          | Purpose                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `OPROOF_PUBLIC_URL`                                      | `http://localhost:8081` (required in production) | The URL people use. Links in emails and SSO redirects use it.                                                    |
| `OPROOF_DATA_DIR`                                        | `./data` (`/data` in the image)                  | Database (SQLite), files, generated secret.                                                                      |
| `OPROOF_SECRET`                                          | generated, stored as `secret.key`                | Signs sessions. If you set it, use 32+ characters and never change it.                                           |
| `OPROOF_SOURCE_URL`                                      | this repository                                  | The About link (AGPL §13). Point it at your fork if you change the code.                                         |
| `OPROOF_LOG_LEVEL`                                       | `info`                                           | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`.                                                    |
| `OPROOF_MAX_UPLOAD_MB`                                   | `5120`                                           | Largest upload. Admins can lower it in the console, not raise it.                                                |
| `OPROOF_RATE_LIMIT_PER_MINUTE`                           | `600`                                            | General requests per minute from one address. Sign-in, codes and share passwords keep their own stricter limits. |
| `OPROOF_TRUST_PROXY`                                     | `false`                                          | Set `true` behind Caddy or nginx so client IPs (rate limits, audit log) are correct.                             |
| `OPROOF_CONTENT_URL`                                     | unset                                            | A second origin for user content such as HTML5 banners. Must differ from the public URL.                         |
| `OPROOF_RENDER_CONCURRENCY`                              | CPU cores − 1 (at least 1)                       | How many files are prepared at once.                                                                             |
| `OPROOF_RENDER_TIMEOUT_S`                                | `120`                                            | Wall-clock limit for preparing one file.                                                                         |
| `OPROOF_RENDER_MEMORY_MB`                                | `1024`                                           | Memory limit for one preparation worker.                                                                         |
| `OPROOF_MAX_INPUT_MP`                                    | `268`                                            | Largest image, in megapixels, that will be prepared.                                                             |
| `OPROOF_MAX_PDF_PAGES`                                   | `500`                                            | Pages prepared per PDF. Longer documents show a note that only the first pages are ready.                        |
| `OPROOF_FFMPEG_PATH`                                     | unset                                            | Path to an ffmpeg you supply (see [Video and audio](#video-and-audio)). Unset: browsers prepare video and audio. |
| `OPROOF_FFPROBE_PATH`                                    | `ffprobe` next to ffmpeg                         | Path to ffprobe, if it isn't beside ffmpeg.                                                                      |
| `OPROOF_ALWAYS_PROXY`                                    | `false`                                          | With ffmpeg: make a WebM copy of every video, not only ones browsers can't play.                                 |
| `OPROOF_MEDIA_TIMEOUT_S`                                 | `3600`                                           | With ffmpeg: wall-clock limit for preparing one video or audio file.                                             |
| `PORT`, `HOST`                                           | `8081`, `0.0.0.0`                                | Listen address.                                                                                                  |
| `DATABASE_URL`                                           | SQLite in the data dir                           | `postgres://user:pass@host:5432/db` switches to PostgreSQL.                                                      |
| `S3_*`                                                   | unset (local disk)                               | Any S3-compatible store: `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, keys, `S3_FORCE_PATH_STYLE`.                   |
| `SMTP_URL`, `SMTP_FROM`                                  | unset                                            | Email for review invitations, codes and notifications. Strongly recommended; see below.                          |
| `OPROOF_WEB_PUSH`                                        | `false`                                          | Lets people turn on notifications on their devices (sends through browser vendors' push services).               |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | generated, stored as `vapid.json`                | Web Push keys. Set them only to share keys across reinstalls.                                                    |
| `OPROOF_OUTBOUND_PRIVATE_HOSTS`                          | unset                                            | Host names allowed to resolve to private addresses for outbound posts, e.g. `chat.internal`.                     |
| `OIDC_*`                                                 | unset                                            | Single sign-on; see below.                                                                                       |

`deploy/compose/.env.example` lists every variable with comments.

## Single sign-on (OIDC)

OpenProof works with any OpenID Connect provider (for example Microsoft Entra ID, Google Workspace, Okta, Keycloak or Authentik).

1. In your provider, create a web application with the redirect URI `https://<your domain>/api/v1/auth/oidc/callback` and the scopes `openid email profile`.
2. Set `OIDC_ISSUER` (the issuer URL, without `/.well-known/...`), `OIDC_CLIENT_ID` and, for confidential clients, `OIDC_CLIENT_SECRET`.
3. Optional: `OIDC_ALLOWED_DOMAINS=yourcompany.com` limits who can sign in; `OIDC_AUTO_CREATE=false` requires an invite before someone's first SSO sign-in; `OIDC_BUTTON_LABEL` changes the button text.
4. Restart, then run `oproof doctor` to check discovery.

People are matched by their provider subject after the first sign-in, and by verified email the first time. Once SSO works, you can turn on **Single sign-on only** in Administration → Organization; the owner can still use a password, so you can't lock yourself out.

## Security settings

- **Require two-factor sign-in:** everyone must set up an authenticator app before they can do anything else. The server enforces this, not only the web app.
- **Allowed email domains:** limit who can use open invite links.
- **Rate limits:** sign-in, registration and 2FA attempts are limited per IP address (10 per 5 minutes). Set `OPROOF_TRUST_PROXY=true` behind a proxy so limits apply to real client addresses.
- **Audit log:** sign-ins (including failures), role changes, deactivations, invites and settings changes, guest sign-ins, share links created and turned off, original downloads, locks and unlocks, and Chat connections. Administration → Audit log.
- **Decision guard:** approving over open comments asks for confirmation by default (`confirmOpenComments` in the organization settings).

## Email

Set `SMTP_URL` (for example `smtps://user:pass@smtp.example.com:465`) and `SMTP_FROM` (`Proofs <proofs@example.com>`). With email:

- review invitations reach guests with a single-use sign-in link (valid 7 days);
- share-link visitors confirm their email with a 6-digit code before they comment or decide;
- people get review requests and mentions at once and everything else as a digest (each person chooses the delay and quiet hours).

**Without email**, staff get a link to send each guest by hand. Those guests can view and comment, but their email isn't confirmed, so they can't decide; share-link visitors can only view. Configure email before inviting clients.

For local trials, `SMTP_URL=outbox:` writes messages to `<data>/outbox.jsonl` instead of sending them. The server refuses it in production.

## Guests and share links

Guests are external reviewers without an account ([ADR 0010](adr/0010-external-reviewer-identity.md)). They don't count as users, can't sign in to the app, and see only the proofs they were invited to (or that a share link covers), only comments meant for everyone, and only people who aren't hidden from guests.

- **Sign-in links** are single use, stored as hashes, and carried in the URL fragment so they never reach server or proxy logs. A guest session lasts 30 days from last use, 90 days at most.
- **Before deciding**, a guest whose confirmation is more than 24 hours old gets a fresh 6-digit code by email. Codes expire after 15 minutes and allow 5 tries.
- **Share links** are stored hashed (and encrypted with the instance secret, so managers can copy them again). Turning a link off, or removing a guest from a review, ends access immediately, including open connections.
- **Rate limits:** sign-in links 10 per minute per IP; codes 5 per hour per email and 30 per hour per IP; share-link passwords 10 per 15 minutes per link and IP. File requests (previews, tiles, originals) aren't counted against the general per-IP limit, because a zoom session loads hundreds of tiles.
- **Privacy:** for guests we store email, name, when the email was confirmed, sessions (IP address and browser, deleted after 30 days) and their comments and decisions. Set a privacy notice link in Administration → Organization (`privacyNoticeUrl`); it's shown on the guest pages.
- **Decision records** keep a snapshot of the name and email at decision time, the IP address and browser, and the SHA-256 of the file. They are never edited.

## OpenChat

Org admins can connect a project to an OpenChat channel: in OpenChat, create an incoming webhook for the channel; in OpenProof, open the project's settings and paste the URL under **Post to OpenChat**. Review requests, changes required and approvals are posted there with a link back to the proof (people still need access in OpenProof to open it). The URL is stored encrypted. Nothing is sent unless an admin connects a project.

Posts go through an SSRF guard: no redirects, a 5-second limit, and no private, loopback or link-local addresses (such as cloud metadata at 169.254.169.254). If your Chat runs on the same private network, list its host name in `OPROOF_OUTBOUND_PRIVATE_HOSTS` (for example `chat.internal` or `ochat`).

### The `/proof` command in Chat

People can type `/proof inbox` in OpenChat to see what's waiting for their decision, and `/proof approve <link>` to open a proof with Approve ready to confirm (the command never records a decision by itself).

1. In **Administration → Integrations → Chat command**, copy the URL.
2. In OpenChat's administration, add a custom slash command named `proof` with that URL. Copy the signing secret it shows.
3. Paste the secret back in OpenProof and save.

The first time someone uses the command, it replies with a link to connect their chat account; they open it, signed in to OpenProof, and confirm. The link works for an hour. **Turn off** removes the secret and stops the command.

## Integrations

**Administration → Integrations** has:

- **Bots**: accounts for scripts and services, such as a build server that uploads new versions. Create a bot, add it to the projects it works in (like a person), then give it a token with only the permissions it needs. Turning a bot off stops its tokens at once. Bots can't sign in and never get administration rights.
- **Webhooks**: tell another system when proofs, versions, comments or decisions change. Choose the events and, optionally, one project. Each request is signed; the secret is shown once. **Send a test** checks the address, **Deliveries** shows the last 30 days, and a webhook that keeps failing (20 deliveries in a row) is turned off with the reason shown here. Details for developers: [webhooks](api/webhooks.md).

People create their own tokens in **Your account → API tokens**. Tokens expire (90 days by default) and are shown once.

## Import

**Administration → Import** brings in a .zip of files or projects from another review service, with a preview first and undo afterwards. See [moving to OpenProof](migration.md).

## Web Push

Off by default, because browsers deliver push notifications through their vendor's service (Google, Mozilla, Apple). Set `OPROOF_WEB_PUSH=true` to let internal people turn on notifications on their devices in **Your account → Notifications**. The server generates its keys on first start (`<data>/vapid.json`). Guests get email only.

## Overview

**Administration** opens on **Overview**: people, guests, projects and proofs; reviews running and overdue; how much the uploaded files and their previews take up, and free disk space (local storage only); and whether previews are keeping up, with the last failures in plain words. It warns when less than 5 GB is free or more than 20 files wait for previews.

**Guests** lists everyone outside the organization who reviews here, how many proofs they were asked to review, and when they were last seen.

## People

- Roles: **owner** (everything, including other owners), **admin** (people, invites, settings), **member**. Every organization keeps at least one active owner.
- **Deactivating** someone signs them out everywhere immediately and blocks sign-in. Their history stays.

## Labels

**Administration → Labels**: create, rename, recolor and delete the organization's proof labels. Each label has a name (up to 40 characters, unique) and one of seven colors from the annotation palette; everywhere it appears, the color comes with the name. Deleting a label removes it from every proof; the proofs stay. Anyone who can upload to a project can label its proofs, and everyone can filter by labels.

## Review defaults

**Administration → Reviews**:

- **Default workflow:** the workflow template new proofs get in every project, unless a project picks its own (project managers set it in the project's settings, from the organization's templates and that project's own). Templates are saved from a proof's review settings when it's sent for review.
- **Default reminders:** for review stages with a due date that don't set their own. Remind a number of hours before the due date (up to five, for example `24, 4`), on the due date, then every N hours while overdue (at most 5 times), and tell the proof's owner and the project's managers after N hours overdue. Use 0 to turn a reminder off.
- **Workflow templates:** every template you can see, with its scope (everyone, or one project) and its stages ("Internal → Client"). Turn **Start the review on upload** on or off, or delete a template. Proofs that already used a template keep their stages; projects that used it as their default fall back to the organization's default.

## Retention and legal hold

**Administration → Retention**. Retention runs every hour, and every action is recorded in the audit log. Each rule is off at 0, except IP shortening, which defaults to 365 days.

| Rule                                                  | What it does                                                                                                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Archive projects after N days with no activity        | Archived projects are read-only and hidden from inboxes. A project manager can unarchive at any time.                                                                                                                    |
| Remove previews of projects archived for N days       | Frees disk space. Originals stay; viewers see "Previews were removed because this project is archived". Unarchiving prepares the previews again.                                                                         |
| Delete projects archived for N days                   | Deletes the project for good, with every proof, version, comment and decision. Off unless you turn it on, and you're asked to confirm. This can't be undone, so take a [backup](#backups-restore-and-moving-data) first. |
| Shorten IP addresses on decision records after N days | Keeps only the network part of the address.                                                                                                                                                                              |

**Legal hold:** an org owner or admin can turn on **Legal hold** in a project's settings (the "…" button on the project page). Retention never removes the previews of a project on hold or deletes it, even when it's archived. Turn the hold off when it's no longer needed.

## How files are prepared

Every uploaded file is checked by its contents (never its name), then prepared in a separate worker process with the time, memory, pixel and page limits above ([ADR 0007](adr/0007-render-isolation.md)). The main server never opens the file, so a damaged or hostile file can only fail its own job. Workers get no database access, no secrets and an empty environment.

- **Images** get an sRGB preview, a thumbnail and, above 4,096 px, Deep Zoom tiles for sharp zooming. The original color mode, ICC profile name, resolution and bit depth are shown in the viewer. CMYK files are labeled "on-screen color is approximate".
- **SVG** is drawn without scripts or external references, then treated as an image. The original SVG is only ever downloaded, never displayed from the app's address.
- **PDF** (and .ai saved with PDF compatibility) get page sizes, thumbnails, previews and the text of each page. The viewer draws pages as vectors.
- **Photoshop** (.psd, .psb) files are shown from the flattened image Photoshop stores when _Maximize Compatibility_ is on; layers aren't opened. A file saved without it fails with a message telling the uploader to turn the option on and save again.
- **Video and audio** are described in the next section.

Jobs survive restarts. A job that times out or crashes is retried once; a damaged file fails with a message telling the uploader what to do. Previews are a cache: `oproof render --rebuild` regenerates all of them, and they're never needed to restore a backup.

Files live under `<data>/files` (or your S3 bucket). Uploads in progress sit in `<data>/uploads` and are removed after 24 hours if unfinished.

## Command line

Run inside the container with `docker exec oproof oproof <command>`:

| Command                                      | What it does                                                   |
| -------------------------------------------- | -------------------------------------------------------------- |
| `oproof doctor`                              | Checks configuration, data directory, database, renderers, SSO |
| `oproof render --rebuild [--version ID]`     | Prepares previews again (all versions, or one)                 |
| `oproof migrate`                             | Applies database migrations (also done at every start)         |
| `oproof create-admin --email E [--name N]`   | Creates an owner (prints a generated password)                 |
| `oproof reset-password --email E`            | Sets a new password and signs out every session                |
| `oproof backup --out FILE [--no-renditions]` | Writes the whole instance to one `.tar.gz` (see below)         |
| `oproof restore FILE [--force]`              | Restores a backup into an empty instance                       |
| `oproof export --out FILE [--project ID]…`   | Exports projects with originals and review history             |
| `oproof import FILE`                         | Imports an export into this instance                           |
| `oproof import-folder DIR [--yes]`           | Imports a folder on the server (see [migration](migration.md)) |
| `oproof seed-demo`                           | Fills an empty instance with a fictional studio to explore     |

## Backups, restore and moving data

### Back up

```sh
docker exec oproof oproof backup --out /data/backup-$(date +%F).tar.gz
docker cp oproof:/data/backup-$(date +%F).tar.gz .   # then copy it off the server
docker exec oproof rm /data/backup-$(date +%F).tar.gz
```

A backup is one `.tar.gz` holding every table as JSON Lines and every stored file (originals and previews), read from one consistent snapshot. It runs while the server is up. It doesn't depend on the database: a backup made on SQLite restores into PostgreSQL and the other way round, and a backup from an older version restores into a newer one (the database is upgraded afterwards).

- **Previews are a cache.** `--no-renditions` leaves them out, which makes the backup much smaller. After restoring such a backup, every version is queued and prepared again when the server starts (video and audio without ffmpeg are prepared again by the first browser that opens them).
- **The secret.** If `OPROOF_SECRET` isn't set, the generated `secret.key` is in the backup, and the command warns you: it decrypts share links and OpenChat webhook URLs, so keep the backup as safe as the server. If you set `OPROOF_SECRET`, keep that value with your backups; a restore needs the same value.
- **Check a backup** without restoring it: `tar -xzf backup.tar.gz -C /tmp/check && cd /tmp/check && sha256sum -c SHA256SUMS`. `manifest.json` lists the version, database, schema level, and row and file counts.
- Schedule it with cron on the host, e.g. nightly, and keep several generations off the server.

### Restore

Restore goes into an **empty** instance: a fresh data volume and, for PostgreSQL, an empty database. Stop the server first.

```sh
docker compose stop app
docker run --rm -v oproof-restored:/data -v "$PWD":/backup \
  -e OPROOF_PUBLIC_URL=https://proof.example.com ghcr.io/ck42bb/oproof:latest \
  oproof restore /backup/backup-2026-12-01.tar.gz
```

Then point the `app` service at the restored volume (or restore into the original volume after moving it aside) and start it. Restore checks every checksum before it changes anything, refuses a backup made by a newer version, and refuses an instance that already has people or projects. `--force` erases everything in the target first; use it only when you mean it.

### Move from SQLite to PostgreSQL

1. `oproof backup --out /data/move.tar.gz` on the SQLite instance, then stop it.
2. Create an empty PostgreSQL database and set `DATABASE_URL=postgres://user:pass@host:5432/db`.
3. Copy the backup out of the old volume, then run `oproof restore` with that `DATABASE_URL` against a **new** data volume (files come from the backup, and restore wants empty storage), as in [Restore](#restore).
4. Point the `app` service at the new volume, add `DATABASE_URL` to `.env`, start it and run `oproof doctor`.

The same steps move an instance to another server, or from local disk to S3 storage (set the `S3_*` variables before restoring).

### Export and import projects

`oproof export` is for data portability, not backups. It writes chosen projects (`--project ID`, repeatable; all by default) with their folders, proofs, versions with original files and SHA-256, threads, comments with edit history, mentions, participants, review stages and the append-only decision records, in a documented format: [export format](export-format.md). It leaves out everything that grants access or is specific to this server: passwords, sessions, tokens, two-factor secrets, share links, notifications, push subscriptions, the audit log and previews.

`oproof import FILE` brings an export into any instance. People are matched by email; someone who doesn't have an account yet gets a **deactivated** account without a password, listed in the report, so their comments and decisions keep their author (reactivate them in Administration → People). Guests are matched by email. Ids are kept, so decision records come out identical. A project that already exists is skipped, so importing the same file twice is safe. Originals are checked against their SHA-256 and queued to be prepared when the server starts.

Set up the target instance first (owner account via the setup wizard or `create-admin`), so your own account is matched by email.

## Verify the image

Release images are signed with cosign (keyless, from the release workflow) and carry SLSA provenance and an SBOM; the release page also has `sbom.cdx.json` and `THIRD_PARTY_LICENSES.md`. To check an image before you run it:

```sh
cosign verify ghcr.io/ck42bb/oproof:1.0.0 \
  --certificate-identity-regexp 'https://github.com/CK42BB/open-proof/.github/workflows/release.yml@refs/tags/v.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/ck42bb/oproof:1.0.0 --owner CK42BB
```

## Upgrades

Back up, pull the new image and restart. Migrations run automatically at start-up and are forward-only. Read the [changelog](../CHANGELOG.md) first.

```sh
docker exec oproof oproof backup --out /data/pre-upgrade.tar.gz
docker compose pull && docker compose up -d
docker exec oproof oproof doctor
```

## Admin checklist

Run through this on a fresh VPS with Docker to check an install end to end. `scripts/admin-checklist.sh` runs the same steps without a browser (CI runs it against the image on every change; `--local` runs it against a source build).

1. Install and start:

   ```sh
   git clone https://github.com/CK42BB/open-proof.git && cd open-proof/deploy/compose
   cp .env.example .env   # set OPROOF_DOMAIN
   docker compose up -d
   ```

2. `docker exec oproof oproof doctor` reports no `FAIL` lines (`warn` lines name optional features).
3. Create the owner: `docker exec oproof oproof create-admin --email you@example.com --name "Your Name"`. Note the printed password.
4. Open `https://<OPROOF_DOMAIN>`, sign in, and change the password in Your account → Security. `curl -s https://<OPROOF_DOMAIN>/readyz` returns `{"ok":true}`.
5. Upload and review: create a project, upload an image and a PDF, wait for the previews, leave a comment, **Send for review** to yourself as a guest email, and record a decision.
6. Back up while it runs, and copy the backup off the server:

   ```sh
   docker exec oproof oproof backup --out /data/check.tar.gz
   docker cp oproof:/data/check.tar.gz . && docker exec oproof rm /data/check.tar.gz
   ```

7. Restore into a fresh volume and start a second instance from it:

   ```sh
   docker volume create oproof-check
   docker run --rm -v oproof-check:/data -v "$PWD":/backup -e OPROOF_PUBLIC_URL=http://localhost:8091 \
     ghcr.io/ck42bb/oproof:latest oproof restore /backup/check.tar.gz
   docker run -d --name oproof-check -v oproof-check:/data -p 127.0.0.1:8091:8081 \
     -e OPROOF_PUBLIC_URL=http://localhost:8091 ghcr.io/ck42bb/oproof:latest
   curl -s http://127.0.0.1:8091/readyz
   ```

   Sign in there (an SSH tunnel to port 8091 works) with the same account: the project, comments and decision are all there.

8. Export and import into another fresh instance:

   ```sh
   docker exec oproof oproof export --out /data/export.tar.gz
   docker cp oproof:/data/export.tar.gz .
   docker volume create oproof-import
   docker run --rm -v oproof-import:/data -v "$PWD":/backup -e OPROOF_PUBLIC_URL=http://localhost:8092 \
     ghcr.io/ck42bb/oproof:latest oproof import /backup/export.tar.gz
   ```

   The report lists the imported projects and the deactivated accounts it created. Export that instance again and compare the decision records: `projects/*/decisions.jsonl` in both archives are identical.

9. Upgrade: follow [Upgrades](#upgrades); `oproof doctor` passes afterwards.
10. Clean up: `docker rm -f oproof-check && docker volume rm oproof-check oproof-import`.

## Video and audio

The default image contains no video or audio codecs ([ADR 0008](adr/0008-codec-policy.md)). Browsers decode media with their own licensed decoders:

- After an upload, the uploader's browser reads the file and sends back a poster frame, scrub thumbnails, a waveform and the details the viewer needs (duration, frame rate, start timecode). If that tab closes first, the next team member who opens the proof finishes the job. Guests never do this work.
- The original file is what people play and what decisions are recorded against. The previews only help people find their way around it.
- If the browser can't play the file (ProRes, DNxHR, or HEVC in some browsers), the viewer names the codec and says what to do: export a browser-friendly version, or ask you to add ffmpeg.
- Anyone who can see a video or audio proof can play it, including guests whose downloads are off. Playing streams the file, so a determined viewer can save it, just as they can save an image preview. Use download permissions to control the original's download button and link, not secrecy.
- Audio files over 200 MB get no waveform unless ffmpeg is configured; they still play and take comments.

### Adding ffmpeg (optional)

With ffmpeg, the server prepares video and audio itself and makes a VP9/Opus WebM copy of any file browsers can't play. Build a derived image with an ffmpeg you choose (an LGPL build is recommended). The simplest recipe uses Debian's package:

```dockerfile
FROM ghcr.io/ck42bb/oproof:latest
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER node
ENV OPROOF_FFMPEG_PATH=/usr/bin/ffmpeg
```

The image is based on Debian (bookworm) and runs as the `node` user. Debian's ffmpeg package is a GPL build; to use an LGPL build, copy a static LGPL binary into the image instead and point `OPROOF_FFMPEG_PATH` at it.

**Licensing of that derived image is your responsibility.** Distribution builds of ffmpeg often include GPL components and encoders for patent-encumbered formats. Check what your build includes and what that means where you use it. OpenProof calls ffmpeg as a separate program by path and never links to it.

- `OPROOF_FFPROBE_PATH` sets ffprobe's path if it isn't beside ffmpeg.
- `OPROOF_ALWAYS_PROXY=true` makes a WebM copy of every video, so playback doesn't depend on each viewer's browser. It costs CPU time and disk space.
- `OPROOF_MEDIA_TIMEOUT_S` (default one hour) limits one job; transcoding a long video takes a while on a small server.

ffmpeg runs inside the same isolated preparation worker as every other renderer, with the same empty environment. `oproof render --rebuild` prepares existing video and audio again with ffmpeg after you add it.

### Other optional binaries

LibreOffice and Ghostscript (office documents, PostScript) aren't used yet. They will follow the same pattern: a derived image, configured by path, licensing your responsibility.
