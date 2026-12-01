---
name: suite-onboarding-ux
description: Design and build first-run and time-to-value experiences for Open Suite products - setup wizard additions, sample projects with original seeded content, first-task checklists, role-aware empty states, the zero-account guest coach, import CTAs, shortcuts overlay, and measuring time-to-first-value with Playwright. Use when building onboarding, empty states, sample data, the OpenProof guest shell first visit, or any first-run flow in a suite product.
---

# Onboarding and time-to-value

The suite's promise is "one afternoon", so onboarding is a feature with exit criteria, not decoration. Read `brand/CLAUDE.brand.md` (voice, quality bar) and the product PRD's onboarding section (Proof: §6.15, §10) first.

## 1. Principles

1. **Land on real work, not a dashboard tour.** After setup, open the most representative object (the sample banner proof), not an empty home page.
2. **Show, don't explain.** Seeded content demonstrates every core feature in place: threads, a resolved comment, an internal comment, a decision, a second version for compare.
3. **One next step at a time.** The checklist shows 4 items maximum, each a single verb, and completes from real usage (no "mark as done").
4. **Never block.** Every coach mark and checklist is skippable and remembered per user (per email for guests). Nothing reappears after dismissal.
5. **Measure it.** Each product defines time-to-value targets, and CI measures them with scripted Playwright runs (§6).

## 2. Setup wizard additions (on top of `core-auth`'s owner/org steps)

- **One** product question, which configures defaults ("What will you review most?" → images / documents / video / mixed → default workflow, canvas background, and which sample assets to seed).
- **Sample content** toggle, on by default, with the explanation "Adds a small example project you can delete anytime."
- Finish lands directly in the sample, with the checklist open.

## 3. Sample content

- **Original or CC0 only.** Commit the source files and a generation script (`scripts/samples/build.mjs`) and record them in `REUSE.toml`. No real brands, people or client work. Use invented brands with their own names and logos drawn as simple SVGs (e.g. "Harrow & Finch Coffee"). Check the names don't collide with famous marks.
- **Seeder** (`oproof seed-sample`, also called by the wizard):
  - creates the project "Example: Spring campaign";
  - banner proof with 3 versions and visible changes (headline copy, logo size, CTA color);
  - 4-page PDF one-pager with a highlight comment;
  - 20 s clip (rendered from SVG frames by the build script into WebM VP9 so no H.264 is needed) with range comments;
  - two fictional reviewers as guests (`@example.test` emails, sending disabled);
  - one internal comment, one decision, one stage complete.
  - Idempotent; deletable with one action ("Delete example project").
- All sample guests and emails use the reserved `.test` TLD so no mail can ever be sent.

## 4. First-task checklist (Proof)

1. **Upload your first file.** Done on the first non-sample version.
2. **Send it for review.** Done when the first participant is added outside the sample.
3. **See what your reviewer sees.** Opens the guest preview of the sample proof in a new tab, in a simulated guest session that is read-only and needs no email. Done on open.
4. **Record a decision.** Done on the first decision outside the sample.

A completion moment: one sentence plus the next suggestion ("Invite your team" or "Connect Chat"). No confetti.

## 5. Empty states and coach marks

- **Empty state template:** title (what this place is for), one sentence (why it matters), primary action, optional secondary link to docs. Illustrations, if any, are original line art in `brand/assets/illustrations/`, using `currentColor`.
- **Role-aware:**
  - creator ("Upload a file to start a review");
  - producer ("Send work for review and we'll chase reviewers for you");
  - reviewer with nothing pending ("You're all caught up. We'll email you when something needs your decision").
- **Guest coach** (3 steps, max 12 words each, anchored to real UI, keyboard-operable, Esc dismisses):
  1. "Click anywhere on the design to leave a comment."
  2. "Reply to comments here. Your team sees them right away."
  3. "When you're ready, choose your decision here."

  Stored as `guests.coached_at`. Never shown again for that email.

- **Shortcuts overlay** (`?`): grouped (Navigate, Review, Video, Compare), searchable, and generated from the same keymap registry the app uses, so it can't drift. Ships with a printable PDF cheat sheet built from the registry at release time.

## 6. Measuring time-to-value (CI)

Playwright scripts with timers. Fail the build if a p50 regresses by more than 20%:

| Metric (Proof)                              | Script                                                    | Target                                      |
| ------------------------------------------- | --------------------------------------------------------- | ------------------------------------------- |
| Fresh container → wizard done → sample open | `docker run` the image, script the wizard                 | < 90 s machine time; < 5 min in human tests |
| Guest: email link → first comment posted    | Open magic link on a 390×844 viewport, follow coach, post | ≤ 6 interactions, < 60 s in human tests     |
| Guest: decision                             | From the viewer, decide with the guard                    | ≤ 3 interactions                            |
| Producer: ready proof → sent for review     | Click path                                                | ≤ 3 clicks                                  |

Human usability check before M6: 5 non-technical testers (at least 2 on phones) complete the guest flow unaided. Record observations in `docs/research/`. Fix every point where 2+ testers hesitate.

## 7. Import as onboarding

On an empty org (no non-sample proofs after 1 day, or on first visit to Projects), show one dismissible card: "Coming from another tool? Import your proofs and comments." Link to the Import screen, which names supported sources nominatively.

## 8. Done checklist

- [ ] Wizard, sample, checklist, empty states and guest coach in light/dark, 360 px and 1920 px
- [ ] All copy through i18n, voice rules met, no banned words
- [ ] Everything skippable, keyboard-operable and remembered
- [ ] Sample assets original, scripted, in `REUSE.toml`; no mail to `.test` addresses possible
- [ ] Time-to-value scripts green in CI
