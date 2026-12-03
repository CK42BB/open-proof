# 12. Review-loop policies not settled by the PRD

- **Status:** Proposed (drafted in M2, 2026-12-03; waiting for the owner)
- **Date:** 2026-12-03

## Context

Building the review loop (PRD §6.8, §6.9) needed answers the PRD and ADR 0010 don't give. Each choice below is implemented and covered by tests; each is easy to change.

## Decisions

1. **A new version reopens a finished review**, including an approved one (`restart_stage` default). An approval covers the version it was given on; leaving the proof "Approved" while the current file was never approved would misstate the record. Locked proofs can't take new versions, so a locked approval stays put.
2. **Sign-in links copied by staff don't confirm the guest's email.** When the server can't send email, staff get one link per guest to send themselves. Redeeming it opens a session that can view and comment but not decide, because nothing proves the person holding it owns the address (staff could open it themselves). Deciding needs a 6-digit code sent by email. Without email configured, guests can't decide; staff can record decisions on their behalf in M4 (PRD D-10).
3. **Share-link visitors confirm their email before commenting** (not only before deciding), as the security skill specifies. Without email configured, share links are view-only in practice.
4. **A share-link visitor who decides joins the review as a reviewer**, so their decision counts under the stage rule like an invited reviewer's.
5. **A conversation a guest has commented in can't be made internal.** Hiding it would take the guest's own words away from them; staff can start a separate internal thread.
6. **Only org admins connect a project to OpenChat**, and posts go through an SSRF guard that refuses private addresses unless the operator lists the host in `OPROOF_OUTBOUND_PRIVATE_HOSTS`. Org admin is an in-app role, not the server operator, so it shouldn't be able to reach internal services on its own.
7. **Guests see their own decisions in the record**, not other people's. Internal people see the full record with email, IP address and browser.
8. **File routes (previews, tiles, originals) sit outside the general per-IP request limit.** They're authorized per request; a deep-zoom session legitimately loads hundreds of tiles a minute.
9. **Web Push is off until the operator turns it on** (`OPROOF_WEB_PUSH=true`), because it sends through browser vendors' push services and the product makes no outbound calls an admin didn't configure.

## Consequences

- Email is effectively required for client review. The admin guide says so, and `oproof doctor` will check it in M4.
- Reversing 1 is a one-line change in `shared/workflow.ts` plus its tests.
