---
paths:
  - '**/package.json'
  - 'apps/server/src/modules/import/**'
  - 'apps/server/src/modules/migration/**'
  - 'apps/server/src/modules/render/**'
  - 'deploy/**/Dockerfile'
---

# IP and licensing rules (these paths are high-risk)

- New dependency → run `pnpm licenses:check`. Record the dependency in `THIRD_PARTY_LICENSES.md` via `--write`, and add a one-line justification to the PR description. Prefer MIT/ISC/BSD/Apache-2.0. LGPL, GPL-3.0 and AGPL-3.0 are allowed, but note any copyleft obligation.
- External binaries (ffmpeg, LibreOffice, Ghostscript) are **never bundled in the default image**. They are optional, admin-supplied, configured by path, and invoked as separate programs (see Proof ADR 0008).
- Importers call only the vendor's **publicly documented** API, with the customer's own credentials, at or below the documented rate limits. No scraping, no private endpoints, no reverse-engineered formats. Link the vendor doc URL in a code comment at the top of each importer.
- Third-party product names appear only in nominative contexts (import/migration UI and docs). Run the `ip-license-auditor` subagent before the PR.
