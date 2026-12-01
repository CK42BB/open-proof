# API

This page shows how to call OpenProof from scripts, CI and other tools. The web app uses the same API, so everything it does is available here.

- **Base URL:** `https://<your domain>/api/v1`
- **Reference:** `GET /api/v1/openapi.json` (OpenAPI 3.1, generated from the route definitions, so it's always current).
- **Realtime:** WebSocket at `/api/v1/ws`. See [realtime.md](realtime.md).

## Authentication

- **Browser sessions** use an `HttpOnly` cookie. Every non-GET request with a session cookie must send `X-Suite-CSRF: 1`; requests without it get `403 csrf`.
- **API tokens** (`Authorization: Bearer <token>`) for bots and scripts arrive with scoped tokens in M5. Token-authenticated requests don't need the CSRF header.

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

## Example

```sh
# Public server information
curl -s https://proof.example.com/api/v1/info
```
