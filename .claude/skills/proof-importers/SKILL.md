---
name: proof-importers
description: Build OpenProof's import and export - folder/zip archive import with version grouping, importers from Ziflow, Filestage and Frame.io V4 via their publicly documented APIs using the customer's own credentials, the neutral source model on the core-migrate engine (preview, run, report, undo), coordinate conversion, rate limiting, fixture-based tests, and the documented oproof-export format. Use for any work in products/proof/server/src/modules/import or on export/backup.
---

# Import and export

Read PRD §6.13 and §9 first. The pattern is **already proven in Chat**: `products/chat/server/src/modules/migration/model.ts` (neutral model; sources only parse) → `engine.ts` (preview → run → report → undo, privacy rules, audit). R4 extracts the engine shape into `core-migrate`. Proof adds its own neutral model and sources.

## 0. Legal rules (enforced by the `ip-license-auditor` subagent)

- Use only the vendor's **publicly documented** API. The first lines of every source file are:
  ```ts
  // SPDX-License-Identifier: AGPL-3.0-only
  // Source: <vendor> public API — <doc URL> — verified <YYYY-MM-DD> against API version <x>.
  // Uses the customer's own credentials. No undocumented endpoints. Respects documented rate limits.
  ```
- Credentials are entered by the customer's admin. Store them encrypted (key derived from `OPROOF_SECRET`) only for the duration of the import, and delete them on completion or after 7 days.
- Vendor names appear only nominatively on the Import screen and in `docs/migration.md`. No logos.
- Respect each API's terms of use. If a vendor's terms forbid bulk export through the API, the importer must not ship. Record the terms review in the PR.

## 1. Neutral model (`modules/import/model.ts`)

```ts
export interface SrcPerson {
  id: string;
  email?: string;
  name: string;
  internal: boolean;
}
export interface SrcProject {
  id: string;
  name: string;
  folders: SrcFolder[];
  proofs: SrcProof[];
}
export interface SrcFolder {
  id: string;
  name: string;
  parentId?: string;
}
export interface SrcProof {
  id: string;
  name: string;
  folderId?: string;
  versions: SrcVersion[];
  reviewers: SrcReviewer[];
}
export interface SrcVersion {
  id: string;
  number: number;
  createdAt: string;
  uploaderId?: string;
  note?: string;
  file: { name: string; size?: number; mime?: string; download: () => Promise<Readable> };
  pageSizes?: Array<{ w: number; h: number }>; // in the vendor's coordinate units, if known
  fps?: { num: number; den: number };
  threads: SrcThread[];
  decisions: SrcDecision[];
}
export interface SrcThread {
  id: string;
  authorId?: string;
  authorName?: string;
  createdAt: string;
  resolved: boolean;
  visibility: 'everyone' | 'internal'; // default everyone unless the vendor marks private/internal
  anchor?: { page: number; x: number; y: number; units: 'normalized' | 'vendor_px' | 'pt' };
  time?: { frameStart?: number; frameEnd?: number; msStart?: number; msEnd?: number };
  shape?: unknown; // vendor annotation, converted by the source
  comments: Array<{
    id: string;
    authorId?: string;
    authorName?: string;
    body: string;
    createdAt: string;
  }>;
}
export interface SrcDecision {
  personId: string;
  decision: Decision;
  createdAt: string;
  note?: string;
}
```

- **Sources implement** `listProjects()`, `readProject(id, onProgress)`, `estimate()`. Sources never write to the DB.
- **The engine:**
  1. maps people: existing users by email, otherwise guests (`internal: false`) or placeholders for internal people without accounts, claimable later as in Chat;
  2. creates projects, folders and proofs;
  3. streams files through the normal upload finalize path (hash + render jobs);
  4. writes threads and comments with original timestamps;
  5. writes decisions as **historical**: `imported=1`, `version_sha256` of the downloaded bytes, principal snapshot;
  6. records `import_map` rows for undo.
- **Preview** shows counts, people mapping (editable), unconvertible items with reasons, and storage estimate vs free space.
- **Report:** downloadable JSON + readable summary (created / matched / skipped with reasons / approximate positions).
- **Undo:** delete everything in `import_map` for that import (in reverse dependency order) and audit-log it.

## 2. Coordinate conversion

| Vendor units                     | Conversion                                                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| normalized (0–1)                 | as is                                                                                                                                                        |
| pixels of a known rendition size | divide by that rendition's width/height (the vendor must document or return it)                                                                              |
| PDF points                       | divide by the page size in points from our render metadata                                                                                                   |
| unknown / ambiguous              | place the pin at the page center, set `approximate=true`, put the vendor's raw value in the report, and show "Position approximate (imported)" on the thread |

- **Video:** Frame.io V4 comment `timestamp` is a **framestamp starting at 1**, so `frameStart = timestamp − 1`. Verify the semantics for each vendor from its docs and write them in the source file header. When a vendor gives seconds, convert with the version's rational fps (`timeToFrame`) after our metadata is known (a post-render fix-up pass).
- **Shapes:** convert rectangles, arrows and freehand where the vendor documents geometry. Otherwise keep a pin and put "(drawing not imported)" in the comment footer.

## 3. Sources

Verify every endpoint and field name against the live reference **at build time**, then record anonymized fixtures. Field names below are deliberately omitted where they weren't confirmed. Don't guess them.

- **Archive (P0, M1/M5):**
  - zip (streaming, with the zip-bomb limits from `core-files`) or a server-side folder (admin only);
  - folder paths → project/folders;
  - version grouping by regex set (`(.+?)[ _-]?v(\d+)`, `(.+?)[ _-]r(\d+)`, `(.+?)_(\d{3})$`), editable in the preview;
  - sidecar `comments.csv` (P2).
- **Ziflow (P1):** REST reference at `api-docs.ziflow.com`, base `https://api.ziflow.io/v1`, API key from the customer's account admin. Walk proofs (paginated) → versions → files (download) → comments/replies → reviewer decisions.
- **Filestage (P1):** reference at `developers.filestage.io`, base `https://api.filestage.io/ext/v1/`, API key from the customer's team settings (availability depends on the customer's plan; detect a 401/403 and explain). Walk projects → files → versions → comments → reviewers/approvals.
- **Frame.io V4 (P1):** reference at `developer.adobe.com/frameio`. OAuth via the customer's own Adobe Developer Console project (they create the credential; our UI walks them through it). Walk accounts → workspaces → projects → folders/files → version stacks → comments incl. annotations. Respect per-endpoint limits (e.g. 100 calls/min on comment listing at the time of writing) with a token bucket per endpoint family. Legacy (non-V4) Frame.io accounts are P2, using the legacy documented API.

**HTTP client rules:**

- use `safe-fetch` with an allowlist of exactly the vendor API host(s) and documented file-CDN hosts returned by the API;
- retry 429/5xx honoring `Retry-After`, exponential backoff with jitter, max 6 attempts;
- resume a run after restart from the last committed project (checkpoint in `imports.report_json`).

## 4. Tests

- **Fixtures:** recorded responses with all PII replaced (`person1@example.test`), stored under `modules/import/__fixtures__/<vendor>/`, replayed by a fake transport. **No network in CI.**
- **Per source:**
  - preview counts;
  - full run;
  - coordinate conversion (including approximate);
  - decision import as historical;
  - undo leaves zero rows (assert via `import_map` and table counts);
  - resume after a simulated crash mid-project;
  - 429 handling.
- **Archive:** version-grouping table tests; zip-bomb rejection; path traversal (`../`) rejection.

## 5. Export (`oproof-export`, P0)

- Format: a zip with `export.jsonl` + `files/`. The first line is `{"type":"meta","data":{"format":"oproof-export","version":1,"exportedAt":…,"scope":"org"|"project","product":"<brand name>"}}`. Then one line per entity in dependency order: `project`, `folder`, `proof`, `version` (with `sha256`, `file` path), `thread` (normalized geometry), `comment`, `decision`, `stage`, `participant`, `guest` (name + email unless erased), `activity`.
- Originals only. Renditions are regenerable and excluded.
- Re-importable through an `oproof-export` source (same engine). **Round-trip test:** export → import into a clean instance → decision records, hashes, thread geometry and counts are identical.
- Document the format in `products/proof/docs/export-format.md` with a JSON Schema per line type.
- `oproof backup` / `restore` come from `core-cli` (DB + storage snapshot) and are distinct from export.
