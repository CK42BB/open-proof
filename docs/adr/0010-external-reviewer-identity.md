# 10. External reviewer identity

- **Status:** Proposed (from PRD §13; accept before M2)
- **Date:** 2026-12-01

## Context

Client reviewers must be able to comment and decide without creating an account (PRD principle 3), but a decision is only evidence if we know who made it.

## Decision

- Guests are a **separate principal type** (not a user role), identified by a **verified email** via a single-use sign-in link.
- Guests don't count as users, can't sign in globally, and are scoped to one proof or share link.
- **Decisions by unverified identities are impossible.**

## Rejected

- Forcing client accounts: too much friction for the 60-second target.
- Anonymous decisions: worthless as a record.

## Consequences

- `users.role` has no `guest` value in Proof (it does in Chat). Guest tables arrive in M2.
- UI copy says "sign-in link", because "magic" is a banned word in the brand corpus.
