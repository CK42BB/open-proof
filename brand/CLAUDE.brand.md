<!-- SPDX-License-Identifier: CC-BY-4.0 -->

# Brand corpus: voice, design, naming, IP

This file and `brand/brand.json` are the single source of truth for how every suite product looks, sounds and names itself. Every Claude Code session in this repo loads both. If something here conflicts with a skill or a product doc, **this file wins**. Flag the conflict in `docs/suite/STATUS.md` instead of guessing.

Never copy values out of `brand.json` into code. Import them from `@opensuite/brand` (TS) or use the CSS custom properties from `@opensuite/brand/tokens.css`.

## 1. Who we build for

Teams of 5–200 people with no dedicated IT department, run by an office manager or a generalist developer. They pay for software they resent and want to own their data. Every screen is judged by whether a busy non-specialist can finish the task without reading docs.

## 2. Voice

**Plain, direct, warm, specific, calm.**

- Lead with the action or the answer. "Upload a new version" beats "You can upload a new version here if you'd like".
- Use the user's words, not the system's: "Send for review", not "Initiate workflow".
- Use sentence case everywhere: buttons, headings, menu items. No Title Case, no ALL CAPS except keyboard keys.
- Be specific about numbers and time: "3 reviewers haven't decided. Due tomorrow at 5 pm", not "Some reviewers are pending".
- Errors say **what happened, why if known, and what to do next**, in that order. Never blame the user. No "oops".
  - ✅ "This PSD has no flattened preview. In Photoshop, turn on _Maximize Compatibility_ when saving, then upload it again."
  - ❌ "Error: unsupported file."
- Empty states are invitations with one primary action, never a dead end.
- Confirmations of destructive actions name the thing and the consequence: "Delete _Spring Banner Set_? 14 versions and 212 comments will be removed. This can't be undone."
- **Banned words** are listed in `brand.json → voice.banned`. CI enforces the list on UI strings. In docs, avoid them too.
- Product nouns are lowercase in prose ("approve the proof", "add a stage"). Capitalize product **names** only.
- No emoji in UI chrome or system copy. Users may use emoji; we don't.

## 3. Design principles

1. **The work is the hero.** In any viewer or editor, chrome recedes: neutral surfaces, no brand color near the user's content, and panels that collapse. For color-critical surfaces (the Proof viewer canvas) use `viewerCanvas` tokens only. Never tint the surround.
2. **One primary action per view.** A view may have one filled `--brand` button. Everything else is secondary (outlined) or tertiary (text).
3. **Status is never color alone.** Every status pairs a color with an icon and a text label. Status colors are for dots, borders and icons; label text uses `--text`/`--text-soft`. All status tokens meet 3:1 non-text contrast on their theme's `--bg` (checked in CI).
4. **Keyboard first, mouse friendly, touch capable.** Every action is reachable by keyboard and listed in the `?` overlay. Hit targets are at least 32×32 px on desktop and 44×44 px on touch.
5. **Fast feels designed.** Show optimistic UI with retry, skeletons only after 300 ms, and never a spinner without a label after 2 s.
6. **Calm notifications.** Default to digest over instant, never badge-spam, and give every notification a one-click way to turn it down.
7. **Dense where pros work, roomy where newcomers land.** Reviewer views are spacious and self-explanatory. Manager dashboards are compact and tabular (`tabular-nums`).

## 4. UI conventions (all products)

- **Layout:** left nav (`--nav-*` tokens, `--nav-w`), main content, optional right panel (`--panel-w`). Same shell in every product, so the suite feels like one family.
- **Product identity:** suite mark + product glyph in the nav header. The product name comes from `brand.json`. The glyph is the only per-product visual difference. Color stays suite-wide.
- **Type scale:** `tokens.size.*` only. Headings never exceed `h1` inside the app. `display` is reserved for onboarding and empty states.
- **Icons:** Lucide (ISC) only, 16 px inline and 20 px in toolbars, stroke 1.75. No other icon sets, no icon fonts.
- **Motion:** `motion.*` tokens. All motion is functional (where did it go, what changed). `prefers-reduced-motion` sets durations to 0.
- **Themes:** light, dark and system, plus compact density. Every new component is checked in all four combinations before merge.
- **Dates and times:** relative for under 7 days ("2 h ago", "yesterday at 4:10 pm"), absolute otherwise, always in the viewer's timezone, with the full timestamp in a tooltip.
- **Avatars:** initials on a deterministic color derived from the user id hash. External reviewers get a distinct outline ring and the label "Guest".
- **Accessibility:** WCAG 2.2 AA. Visible focus (`:focus-visible` uses `--brand` 2 px with offset). Live regions announce realtime arrivals. Every interactive canvas has a list-based equivalent.
- **i18n:** every string goes through the translation helper. No string concatenation for sentences; use ICU-style placeholders.

## 5. Naming rules

- Display names, codes, env prefixes, CLI names, image names and header prefixes come **only** from `brand.json`. If you find yourself typing a product name in source code, stop and import it.
- Working names are provisional (see `status` in `brand.json`). Code must survive a rename via `pnpm brand:apply` alone.
- Feature names are plain nouns ("Compare", "Stages", "Share link"), not coined terms.

## 6. IP and legal rules (non-negotiable; mirrors the original Chat PRD §5)

- **No copied code** from proprietary products. Code from compatible licenses keeps its attribution in `NOTICE` and `THIRD_PARTY_LICENSES.md`. The CI license gate is the authority on what's allowed.
- **No reverse engineering** of proprietary clients, private APIs or file formats. Interoperability uses only **publicly documented** APIs and formats, using the **customer's own credentials**.
- **Third-party marks are nominative only:** "Import from Ziflow", "Compatible with Slack-format exports". They never appear in product names, feature names, icons, illustrations or marketing that implies affiliation. Allowed paths are listed in `brand.json → legal.nominativeAllowlistPaths`.
- **No copied visual identity.** Layouts use long-established generic conventions (viewer + comment panel; sidebar + list). Colors, icons, illustrations, sounds and copy are original or properly licensed. Never imitate a competitor's distinctive screen.
- **No patent-encumbered codecs bundled.** Browsers decode media. Optional server transcoding uses a binary the **admin** supplies (see Proof ADR 0008).
- **No claims we can't back:** no "legally binding e-signature", no "color-accurate / contract proof", no "SOC 2 / HIPAA / 21 CFR Part 11 compliant". Describe what the software does, not certifications it lacks.
- Every source file carries `SPDX-License-Identifier: AGPL-3.0-only`. Every commit is DCO-signed (`git commit -s`).

## 7. What "done" looks like (quality bar)

A change is done when:

- it works in light, dark and compact, at 360 px wide and at 1920 px;
- it can be operated fully by keyboard, and screen-reader labels exist;
- every string is translated through i18n and has no banned words;
- empty, loading, error and permission-denied states are designed, not defaulted;
- tests exist at the right layer (pure policy: unit; routes: integration; flows: Playwright);
- docs are updated in the same PR (user guide, admin guide or API docs), with screenshots regenerated when UI changed (`pnpm screenshots`);
- the PR passes `brand-check`, the license gate, typecheck, lint, unit and e2e tests.

If you can't meet the bar in the current task, say exactly what's missing in `docs/suite/STATUS.md`. Don't ship a quieter version.
