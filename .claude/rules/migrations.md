---
paths:
  - '**/db/migrations/**'
  - 'apps/server/src/db/schema.ts'
---

# Migration rules

- Forward-only. Never edit a migration that has shipped in a tagged release; add a new one.
- Use the Kysely schema builder only, so the same file runs on SQLite and Postgres. Dialect-specific SQL (FTS5 vs tsvector) goes behind the existing dialect helpers.
- Name files `NNNN_short_description.ts`. Core fragments are composed by each product's migration list, never run on their own.
- Each migration runs in a transaction and must be safe on a database with production-sized data: add indexes for every new foreign key and every column used in a WHERE clause on a hot path.
- Add an upgrade test case when a migration transforms existing data.
