# Admin guide

This page covers configuring, securing and maintaining an OpenProof instance.

## Configuration

OpenProof is configured with environment variables, validated at startup. A wrong value stops the server with a message naming the variable and an example. Product variables use the `OPROOF_` prefix; variables shared by every Open Suite product are unprefixed.

| Variable                | Default                                          | Purpose                                                                                        |
| ----------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `OPROOF_PUBLIC_URL`     | `http://localhost:8081` (required in production) | The URL people use. Links in emails and SSO redirects use it.                                  |
| `OPROOF_DATA_DIR`       | `./data` (`/data` in the image)                  | Database (SQLite), files, generated secret.                                                    |
| `OPROOF_SECRET`         | generated, stored as `secret.key`                | Signs sessions. If you set it, use 32+ characters and never change it.                         |
| `OPROOF_SOURCE_URL`     | this repository                                  | The About link (AGPL §13). Point it at your fork if you change the code.                       |
| `OPROOF_LOG_LEVEL`      | `info`                                           | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`.                                  |
| `OPROOF_MAX_UPLOAD_MB`  | `5120`                                           | Largest upload. Admins can lower it in the console, not raise it.                              |
| `OPROOF_TRUST_PROXY`    | `false`                                          | Set `true` behind Caddy or nginx so client IPs (rate limits, audit log) are correct.           |
| `OPROOF_CONTENT_URL`    | unset                                            | A second origin for user content such as HTML5 banners. Must differ from the public URL.       |
| `PORT`, `HOST`          | `8081`, `0.0.0.0`                                | Listen address.                                                                                |
| `DATABASE_URL`          | SQLite in the data dir                           | `postgres://user:pass@host:5432/db` switches to PostgreSQL.                                    |
| `S3_*`                  | unset (local disk)                               | Any S3-compatible store: `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, keys, `S3_FORCE_PATH_STYLE`. |
| `SMTP_URL`, `SMTP_FROM` | unset                                            | Email for reviewer invitations and notifications (from M2).                                    |
| `OIDC_*`                | unset                                            | Single sign-on; see below.                                                                     |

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
- **Audit log:** sign-ins (including failures), role changes, deactivations, invites and settings changes. Administration → Audit log.

## People

- Roles: **owner** (everything, including other owners), **admin** (people, invites, settings), **member**. Every organization keeps at least one active owner.
- **Deactivating** someone signs them out everywhere immediately and blocks sign-in. Their history stays.

## Command line

Run inside the container with `docker exec oproof oproof <command>`:

| Command                                    | What it does                                           |
| ------------------------------------------ | ------------------------------------------------------ |
| `oproof doctor`                            | Checks configuration, data directory, database, SSO    |
| `oproof migrate`                           | Applies database migrations (also done at every start) |
| `oproof create-admin --email E [--name N]` | Creates an owner (prints a generated password)         |
| `oproof reset-password --email E`          | Sets a new password and signs out every session        |

Backup, restore and export commands arrive in M4. Until then, back up the data volume (stop the container first for a consistent SQLite copy).

## Upgrades

Pull the new image and restart. Migrations run automatically at start-up and are forward-only. Read the [changelog](../CHANGELOG.md) first.

## Optional binaries

The default image contains no video or audio codecs, LibreOffice or Ghostscript ([ADR 0008](adr/0008-codec-policy.md)). From M3 you can build a derived image (`FROM ghcr.io/ck42bb/oproof` plus your package install) and point `OPROOF_FFMPEG_PATH` and friends at the binaries. Licensing of that derived image is your responsibility.
