---
name: suite-brand
description: Apply the Open Suite brand corpus (names, identifiers, design tokens, voice, IP rules) to UI, copy, docs, emails, manifests and marketing. Use whenever writing user-facing strings, styling components, naming anything, generating docs or screenshots, or creating assets for any suite product.
---

# Applying the suite brand corpus

The corpus is `brand/brand.json` (data) plus `brand/CLAUDE.brand.md` (rules). When this skill is installed as a plugin outside the monorepo, the same files are at `corpus/brand.json` and `corpus/CLAUDE.brand.md` next to this file. **Read both before producing anything user-facing.** This skill tells you how to apply them; it never restates their values, because values change and copies go stale.

## 1. Names and identifiers

- In TS/TSX, import from `@opensuite/brand`:
  ```ts
  import { brand } from '@opensuite/brand';
  const p = brand.products.proof; // p.name, p.code, p.envPrefix, p.cliName, p.port, p.exportFormat
  const title = `${p.name} · ${org.name}`;
  ```
- In docs (Markdown), write the current display name, but generate any **tables of identifiers** (env vars, image names, CLI) with `pnpm brand:apply`. Don't hand-type them.
- In config files (compose, manifest, Dockerfile labels), use the templated versions in `brand/templates/` rendered by `brand:apply`.
- Never invent a coined feature name. Use plain nouns: _Compare_, _Stages_, _Share link_, _Decision record_.

## 2. Styling

- Import tokens once per app: `import '@opensuite/brand/tokens.css';`
- Use CSS custom properties only:
  - color `var(--brand)`, `var(--text-soft)`, `var(--status-approved)`;
  - space `var(--space-3)`; radius `var(--radius-md)`; motion `var(--motion-base) var(--motion-ease)`.
- **No literals** for color, shadow, radius, font-size or duration in component CSS. `brand-check` fails the build. If a token is missing, add it to `brand.json` in a separate commit titled `brand: add <token>` and explain why in the PR.
- Status UI is always a **dot/icon + text label**: `<StatusBadge status="changes_required" />` from `core-ui`. Never render status as color alone.
- Viewer surfaces (artwork canvas) use `--viewer-*` tokens only. Never put `--brand` within 24 px of user artwork.
- Annotation strokes use `--annotation-1…8` plus a 1 px contrasting outline (`paint-order: stroke`) so marks read on any artwork.

## 3. Writing UI copy

Work through this checklist for every string:

1. Is the action verb first? ("Upload new version", "Send for review")
2. Is it sentence case?
3. Is it specific? Numbers, names and times beat "some" and "soon".
4. If it's an error: does it say what happened, why (if known), and the next step? Is it free of blame and of "oops"?
5. Is it free of the banned words in `brand.json → voice.banned`?
6. Is it in the locale file through `t('…')` with ICU placeholders, not concatenated?
7. Would a client reviewer who has never seen the product understand it without a tooltip?

**Patterns:**

| Situation           | Pattern                                     | Example                                                                                                             |
| ------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Empty state         | What this place is for + one primary action | "No proofs yet. Upload a file to start a review." [Upload]                                                          |
| Destructive confirm | Name + consequence + irreversibility        | "Delete _Spring banners_? 14 versions and 212 comments will be removed. This can't be undone."                      |
| Waiting on others   | Who, what, when                             | "Waiting on Ana and 2 others · due tomorrow at 5 pm"                                                                |
| Render failure      | Cause + fix in the user's tool              | "This PSD has no flattened preview. In Photoshop, turn on _Maximize Compatibility_ when saving, then upload again." |
| Success             | Past tense, what happens next               | "Sent to 4 reviewers. We'll remind them the day before it's due."                                                   |
| Guest-facing        | No internal jargon ("stage", "workflow")    | "Your review is requested" not "You are a participant in Stage 2"                                                   |

## 4. Docs and release notes

- Docs use second person ("you"); release notes may use "we".
- Lead every doc page with one sentence saying what the page lets you do.
- Screenshots come from `pnpm screenshots` (seeded demo data, both themes). Never hand-crop or use real client data.
- Third-party names appear only nominatively and only in the paths listed in `brand.json → legal.nominativeAllowlistPaths`.

## 5. Assets

- Icons: Lucide only, 16/20 px, stroke 1.75.
- New illustrations or glyphs must be original SVGs. Add the file and its license line to `REUSE.toml` in the same commit.
- Sample/demo content: original or CC0 only, recorded in `REUSE.toml`. No real brands, logos, people or client work.

## 6. Self-check before you finish

- [ ] No hard-coded product name, env prefix or color in the diff (`pnpm brand:check`)
- [ ] All new strings go through i18n, with no banned words
- [ ] Light, dark, compact; 360 px and 1920 px checked
- [ ] Status shown with icon + text
- [ ] Docs and screenshots updated in the same PR
