---
paths:
  - 'apps/web/**/*.{ts,tsx,css}'
  - 'packages/brand/**/*.{ts,css}'
---

# Web rules

- Styling uses CSS custom properties from `@opensuite/brand/tokens.css` only. No color, size or shadow literals (CI `brand-check` fails on them). Component CSS sits next to the component.
- Server state is fetched through the product's typed API client and kept in Zustand stores that realtime events patch directly. Don't refetch on every event.
- Every string goes through `t()`. Sentences use placeholders, never concatenation.
- Every interactive element is keyboard reachable, has an accessible name, and is listed in the `?` shortcuts overlay if it has a shortcut.
- Render user-generated text through the sanitizing markdown renderer. Never use `dangerouslySetInnerHTML` with unsanitized input.
- Design every state: empty, loading (skeleton after 300 ms), error with recovery action, permission denied, offline.
- Check light, dark and compact themes, and 360 px and 1920 px widths, before calling a UI change done.
