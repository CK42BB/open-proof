---
name: proof-external-review-security
description: Build OpenProof's external-reviewer model and its security boundary - guest principals, magic links, email verification, share links (password, expiry, permissions), guest sessions, the query-layer visibility filters that keep internal threads and people from leaking, realtime fan-out predicates, watermarking, content-origin isolation, rate limits, privacy/erasure, and the guest-leak test suite. Use for any work in modules/sharing, permissions.ts, guest UI, or anything a guest can reach.
---

# External review and the security boundary

Read PRD §6.9, §8.5, ADR 0010 and `products/proof/CLAUDE.md` first. The promise: **a client can review without an account, and can never see anything internal.** A single leak breaks trust with an agency's client. Treat this module like auth code.

## 1. Principals

| Type    | Identity                      | Created by                                                            | Scope                                                                                      |
| ------- | ----------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `user`  | core account (password/OIDC)  | admin/invite                                                          | project membership + participant rows                                                      |
| `guest` | verified email + display name | inviting an unknown email, or a share-link visitor verifying an email | **only** the proofs where they're a participant, plus targets of share links they redeemed |
| `team`  | group of users (P1)           | admin                                                                 | expands to users at evaluation time                                                        |

Guests never become users implicitly. Upgrading (W-6, P2) is an explicit admin action.

## 2. Magic links

"Magic link" is the engineering term. In UI and email copy, call it a **review link** or **sign-in link**: "magic" is on the banned-words list.

- **Code:** 32 random bytes, base64url. Store only `sha256(code)` in `magic_links`. TTL: 7 days for review invitations (sign-in purpose) and 15 minutes for email-verification codes. Single use; `used_at` is set atomically (`UPDATE … WHERE used_at IS NULL`).
- **Email link:** `/r/<proofId>#k=<code>`. Use the **fragment** so the code never reaches server logs, proxies or Referer. The page JS POSTs the code to `/api/v1/guest/redeem`, then `history.replaceState` strips the fragment.
- **Redeem:**
  1. verify the hash, expiry and unused state;
  2. create `guest_sessions` (cookie `__Host-${brand.products.proof.code}_guest`, i.e. `__Host-oproof_guest`, `HttpOnly`, `Secure`, `SameSite=Lax`, path `/`; 30-day sliding window, capped at 90 days);
  3. set `email_verified_at` if not already set;
  4. write the audit log.
- **Forwarded links:** the session is the email's identity. Show "Reviewing as ana@client.com · Not you?". "Not you?" signs out and offers to request your own invite (the proof owner gets an access request). Never silently let a forwarded link decide as someone else: decisions on a session older than 24 h without recent verification ask for a fresh 6-digit code sent to the email (step-up).
- Rate limits (`@fastify/rate-limit`):
  - redeem: 10/min per IP;
  - code send: 5 per hour per email and 30 per hour per IP;
  - share-link password: 10 per 15 min per link + IP, with exponential backoff.

## 3. Share links

- **Token:** 24 random bytes, base64url, stored hashed. URL `/s/<token>`.
- **Gate page order:**
  1. revoked or expired → generic "This link is no longer active" (no proof name);
  2. password, if set (argon2id or scrypt via `core-auth`);
  3. identity, required for comment or decide: name + email, then a 6-digit code to the email when `can_decide` or `require_verified_email` is set.
- A redeemed share link creates a guest session scoped `share_link:<id>`. Permissions are re-checked against the link on **every** request (revocation is immediate).
- Folder/bundle links grant the proofs inside at request time (a proof moved out loses access).
- Owners see per-link access logs: who, when, and what they did.

## 4. Visibility filters (query layer, never in memory)

Every list or detail query that can return threads, comments, participants, activity or search results takes an `Actor` and adds predicates:

```ts
// SPDX-License-Identifier: AGPL-3.0-only
export function threadVisibility(qb: SelectQueryBuilder<DB, 'threads', any>, actor: Actor) {
  if (actor.kind === 'user') return qb; // project access checked separately
  return qb.where('threads.visibility', '=', 'everyone'); // guests: everyone-threads only
}
export function participantVisibility(qb, actor: Actor) {
  if (actor.kind === 'user') return qb;
  return qb.where((eb) =>
    eb.or([
      eb('participants.visible_to_guests', '=', 1),
      eb.and([
        eb('participants.principal_type', '=', 'guest'),
        eb('participants.principal_id', '=', actor.id),
      ]),
    ]),
  );
}
export async function proofScopeForGuest(db: DB, guest: GuestActor) {
  // proof ids this guest may see right now
  // participant rows ∪ proofs targeted (directly or via folder/bundle) by the session's active share link
}
```

- **Comments** inherit their thread's visibility. **Mentions:** a guest can only mention principals visible to them. An internal user mentioning a guest inside an internal thread is rejected (the guest would be notified of something they can't see).
- **Activity:** guests see only events about everyone-visible items, decisions, and versions. Internal labels, workflow configuration and share links are never exposed.
- **Search:** guest search is limited to proof names and everyone-visible comment text within their scope.
- **Counts leak too:** a "12 comments" badge must count only visible threads for that actor.
- **With S-5 (hide internal identities):** serialize internal authors as `{ name: org.display_team_name, avatar: org.logo }` for guest actors. The DTO mapper takes the actor; the raw user never reaches the guest serializer.

## 5. Realtime

- On connect, compute the actor's scope. On subscribe, check `canViewProof`.
- `hub.publish` passes each event through `canReceive(actor, event)`, which applies the same predicates.
  - Internal thread events are dropped for guests.
  - `presence.viewing` lists only principals visible to the receiver.
- A guest socket can only subscribe to proofs in scope. Re-validate the scope every 5 minutes and on share-link revocation (the server closes affected sockets).

## 6. Content isolation and downloads

- **Renditions and originals:** `Content-Disposition` (inline for images and PDFs rendered by our viewer; attachment for originals), `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'`, `Cross-Origin-Resource-Policy: same-site`.
- With `OPROOF_CONTENT_URL`, serve all user bytes from that origin through **signed, expiring URLs** (`?exp=&sig=`, HMAC with a key derived from `OPROOF_SECRET`, TTL 10 min). The app origin's CSP allows only that origin for img/media/frame.
- **HTML5 packages (F-10)** are allowed only when `OPROOF_CONTENT_URL` is set and is a different **site** (not just a different subdomain of the same registrable domain sharing cookies; `doctor` checks it).
  - Iframe: `sandbox="allow-scripts"`, **without** `allow-same-origin`, `allow-popups` or `allow-top-navigation`.
  - CSP on package responses: `connect-src 'none'` by default (the uploader can allow listed hosts with a warning).
- **Downloads of originals** by guests are off by default (S-6). Every original download is audit-logged with the principal.

## 7. Watermark (S-6, P1)

Applied **client-side** as an overlay layer above the artwork in the guest shell, plus **server-side** burn-in on any downloadable preview for guests. Text: `name · email · YYYY-MM-DD HH:mm`, 12% opacity, tiled at 30°. The overlay alone is a deterrent, not protection; say so in the admin guide.

## 8. Privacy

- **Guest data stored:** email, name, verification time, sessions (IP and user agent for security, 30-day retention), comments, decisions (IP per org retention).
- A privacy notice link is on the gate page and in the guest shell footer. The admin configures its URL. Default text ships in docs.
- **Guest self-service:** "My data" lists their comments and decisions on this proof, exports JSON, and deletes their comments (tombstoned).
- **Admin erase:**
  - sets `erased_at`;
  - replaces the name with "Erased reviewer" and the email with `sha256(salt‖email)` in snapshots;
  - deletes sessions and magic links;
  - keeps decision rows, which hold no PII beyond the hash, so the record stays intact.

## 9. Guest-leak test suite (M2 exit criterion; runs on every PR touching sharing, review, search, realtime or serializers)

1. **Seed:** one project with internal and everyone threads, internal-only participants, hidden-identity mode on and off, two guests on different proofs, an expired share link and a revoked share link.
2. **For each guest actor, crawl every GET endpoint in the OpenAPI spec** with plausible ids (theirs, others', internal), plus realtime subscriptions and the search API. Assert:
   - no response or event contains any seeded internal thread id, internal comment text sentinel (`INTERNAL-SENTINEL-…`), internal user email, or another guest's email;
   - out-of-scope resources return 404 (not 403);
   - counts match visible items only.
3. Mutation attempts as a guest:
   - post an internal comment;
   - mention an internal user hidden from guests;
   - decide without verification;
   - decide on another proof;
   - use a revoked link.

   All must be rejected.

4. Timing: a 404 for an existing-but-hidden proof and for a non-existent id don't differ by more than 20 ms at p95 (no existence oracle).

Run the `ip-license-auditor` and `a11y-reviewer` subagents on the guest shell PR. Get a manual pen-test sign-off before M6.
