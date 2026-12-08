# 15. Integrations and import policies not settled by the PRD

- **Status:** Accepted (2026-12-08)
- **Date:** 2026-12-08

## Context

M5 adds scoped API tokens, bot accounts, outgoing webhooks, the CLI upload, the Chat `/proof` command, archive import and importers from other review services (PRD §6.12, §6.13, §9, M-1–M-5). These choices aren't in the PRD. Each is implemented and tested, and each is easy to change unless it says otherwise. The owner accepted this ADR on 2026-12-08. Item 17 (Frame.io) still needs a legal check before it ships in a release.

## Decisions

### Tokens and bots

1. **Six scopes:** `proofs:read`, `proofs:write`, `comments:write`, `decisions:read`, `decisions:write`, `admin`. The PRD names read/write/admin; `decisions:*` is added so a dashboard can read approvals without being able to record one, and recording a decision by token is a separate, deliberate grant. `proofs:write` implies `proofs:read`, `decisions:write` implies `decisions:read`. Tokens from before M5 (`read`, `write`) are read as `proofs:read` + `decisions:read` and `proofs:write` + `comments:write`.
2. **Every route has a scope** (OpenAPI `x-token-scope`): GETs need `proofs:read`, writes `proofs:write`, admin routes `admin`, and account routes (password, sessions, 2FA, tokens, profile, push) can't be used with a token at all ("session"). A token never does more than its owner may.
3. **Tokens expire after 90 days by default** (30, 90, 365 or never), are shown once, stored hashed, and revoked one by one.
4. **Bots are accounts with the `bot` role**, created by admins, added to projects like people, and given tokens by admins. Bots never get `admin` and can't sign in. Turning a bot off stops its tokens at once.

### Webhooks

5. **Admins only, org-wide or one project.** The suite envelope `{ id, type, createdAt, product, data }`, signed `X-Suite-Signature: v1=<hex HMAC-SHA256(secret, timestamp + "." + body)>` with `X-Suite-Timestamp`; receivers should reject timestamps more than 5 minutes off. `X-Suite-Event` and `X-Suite-Delivery` (the id, for de-duplication) are added.
6. **Retries:** after 1, 5, 30, 120, 360 and 1440 minutes (seven attempts over about 33 hours), each with a 10-second timeout; 2xx is success. After 20 deliveries in a row fail, the webhook is turned off with the reason shown to admins. Deliveries are kept 30 days.
7. **Payloads name people, never their email addresses.** Internal comments are included (webhooks are set up by admins, who can read them) with `thread.visibility: "internal"`, so a receiver that forwards to clients can filter them out.
8. **Outbound only through the SSRF guard;** private addresses need `OPROOF_OUTBOUND_PRIVATE_HOSTS`, as for the Chat webhook.

### Chat `/proof`

9. **The command never records a decision.** `/proof approve <link>` replies with a link that opens the proof with Approve offered first; the person confirms in the app, where the open-comments guard, verification and the record's IP and browser apply as always.
10. **Accounts are linked by a signed link** (`/chat/link#c=…`, HMAC with the server secret, 1 hour, chat user id and name inside), confirmed by the signed-in person. The code lives in the URL fragment so it never reaches server logs.
11. **Signature prefix.** We send `v1=` (suite spec) and accept Chat's `sha256=` on incoming commands; the difference is noted for Chat under "Upstream to Chat".

### Import

12. **Preview first, then run, then undo.** Nothing is created until the admin runs an import. Everything created is recorded (`import_map`), and undo removes exactly that, newest first; guests the import created are removed only if nothing else refers to them. Undo also removes anything people added to imported proofs since (it deletes the proofs), and the confirmation says so.
13. **People:** matched to accounts by email; everyone else becomes a guest (internal people without an account are listed in the report, to invite). The import sends no email. People without an address in the source get a placeholder `imported-<hash>@import.invalid` guest. New projects get the person who runs the import as manager.
14. **History is kept as history:** comments keep their authors and times; decisions are `imported` records with the original time, the SHA-256 of the file as imported, a snapshot of the person, and earlier decisions by the same person superseded by later ones, in a completed stage named after the source's ("Imported review" when it has none). A position the source doesn't document is a centre pin marked approximate, and a drawing we can't convert is noted on the comment.
15. **Ziflow:** imported with the customer's API key from the public API. Its marker coordinates aren't documented, so every positioned comment comes in approximate. Using the API is subject to Ziflow's terms, which bind the customer; the import page says the key is the customer's own.
16. **Filestage: not built.** Its API documentation is shared under terms we treat as confidential, and its terms bar using the API to build a competing product. A public AGPL importer would conflict with both. Customers can export a .zip and use the archive import. Revisit only with Filestage's written permission.
17. **Frame.io V4: built, needs legal review before release.** It uses plain HTTPS and the customer's own Adobe Developer Console credential, bundles no Adobe SDK, and calls only documented endpoints at below the documented rate limits. Adobe's Developer Terms (§6.6) restrict combining Adobe materials with copyleft licenses such as the AGPL; we believe a client of a public HTTP API distributes no Adobe materials, but that's a legal judgement for the owner. Until it's cleared it must not ship in a release; removing it is one entry in `VENDOR_SOURCES` (the import page lists what the server offers). Before release, also confirm that `include=owner,replies` on comments is supported (the reference declares one value) and consider one running import per credential, since the limits are per user.
18. **Archive limits:** .zip up to 4 GB (no ZIP64), at most 20,000 files, entries no larger than the upload limit, and a file that expands more than 200× is refused as a ZIP bomb. Unsafe paths (absolute, `..`) and encrypted entries are listed in the preview and not imported. Larger exports go through `oproof import-folder` on the server (admins with shell access only; symbolic links aren't followed).
19. **Credentials** for a service are encrypted at rest and deleted when the import finishes, or after 7 days if it never does. Staged archives go after 7 days too.
20. **Resume:** an import checkpoints after each source project. One that stops (restart, crash, error) is resumed by the scheduler, or by "Continue the import", from the first unfinished project; that project's partial rows are removed first, so nothing is duplicated.

## Consequences

- The scope table and the retry schedule are constants; widening a scope later is safe, narrowing one breaks scripts.
- Undo deleting later work is the price of a clean undo; the confirmation names it.
- Decisions rows gain one more permitted update (the importer's `superseded_by` chaining); the append-only test lists it.
