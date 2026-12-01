# Forking and rebranding

This page shows how to adapt OpenProof for your organization while keeping upgrades easy.

- **Rename and recolor:** edit `brand/brand.json` (names, codes, env prefix, colors), run `pnpm brand:build`, then `pnpm brand:check`. Code reads every name and identifier from the generated `@opensuite/brand` package; CSS uses only the generated custom properties. Remember that changing `envPrefix` changes every environment variable name.
- **Source link:** set `OPROOF_SOURCE_URL` to your fork. AGPL §13 requires offering your modified source to people who use it over a network.
- **Storage:** local disk and any S3-compatible service are built in (from M1). The `Storage` interface is the extension point for others.
- **Search:** SQLite FTS5 and Postgres full-text search sit behind a `SearchProvider` interface (from M4).
- **Trademarks:** don't use other companies' marks in your product name or branding. See NOTICE.
