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

## Web Push

Off by default, because browsers deliver push notifications through their vendor's service (Google, Mozilla, Apple). Set `OPROOF_WEB_PUSH=true` to let internal people turn on notifications on their devices in **Your account → Notifications**. The server generates its keys on first start (`<data>/vapid.json`). Guests get email only.

## People

- Roles: **owner** (everything, including other owners), **admin** (people, invites, settings), **member**. Every organization keeps at least one active owner.
- **Deactivating** someone signs them out everywhere immediately and blocks sign-in. Their history stays.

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

| Command                                    | What it does                                                   |
| ------------------------------------------ | -------------------------------------------------------------- |
| `oproof doctor`                            | Checks configuration, data directory, database, renderers, SSO |
| `oproof render --rebuild [--version ID]`   | Prepares previews again (all versions, or one)                 |
| `oproof migrate`                           | Applies database migrations (also done at every start)         |
| `oproof create-admin --email E [--name N]` | Creates an owner (prints a generated password)                 |
| `oproof reset-password --email E`          | Sets a new password and signs out every session                |

Backup, restore and export commands arrive in M4. Until then, back up the data volume (stop the container first for a consistent SQLite copy).

## Upgrades

Pull the new image and restart. Migrations run automatically at start-up and are forward-only. Read the [changelog](../CHANGELOG.md) first.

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
