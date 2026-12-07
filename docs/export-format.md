# Export format (`oproof-export`, version 1)

`oproof export` writes projects to a neutral, documented archive so your work can leave this server: to another OpenProof instance (`oproof import`), to an archive, or to another tool. This page is the format reference. Backups (`oproof backup`) are a different, whole-instance format described in the [admin guide](admin-guide.md#backups-restore-and-moving-data).

## Container

A gzip-compressed POSIX tar file. Text entries are UTF-8. Rows are [JSON Lines](https://jsonlines.org/): one JSON object per line, with the column names of the database table as keys.

```
manifest.json
projects/<project id>/project.json
projects/<project id>/<table>.jsonl          one per table, see below
projects/<project id>/originals/<version id> the original file of each version, byte for byte
people.jsonl
labels.jsonl                                  when the instance has labels
SHA256SUMS                                    always last
```

`SHA256SUMS` has one line per entry, `<sha256 hex>  <path>`, the format `sha256sum -c` reads. `oproof import` checks every entry against it before it changes anything.

## Values

- **Ids** are [ULIDs](https://github.com/ulid/spec): 26 characters, globally unique, sortable by creation time. They are kept on import.
- **Times** are ISO 8601 UTC strings, e.g. `2026-11-03T14:05:09.120Z`.
- **Booleans** are `0` or `1`. **JSON-valued columns** (names ending in `_json`, `preferences`, `metadata`) are JSON text inside the string.
- **People** appear as ids in the rows (`author_id`, `principal_id`, `owner_id`, `uploaded_by`, ...). `people.jsonl` resolves every one of them to an email and a name. Where a row has a `*_type` column next to an id (`author_type`, `principal_type`), it says whether the id is a `user` (an account) or a `guest` (an external reviewer).

## manifest.json

| Field           | Meaning                                                                        |
| --------------- | ------------------------------------------------------------------------------ |
| `format`        | Always `oproof-export`                                                         |
| `formatVersion` | `1`. A reader must refuse versions it doesn't know.                            |
| `product`       | Product name of the writer                                                     |
| `appVersion`    | Version of the writer                                                          |
| `schema`        | Database migrations applied on the writer: tells which columns rows can have   |
| `createdAt`     | When the export was made                                                       |
| `projects`      | `[{ id, name, proofs, versions }]`, one per exported project, in archive order |

## people.jsonl

Users: `{ "type": "user", "id", "email", "name", "deactivated" }`.
Guests: `{ "type": "guest", "id", "email", "name", "emailVerifiedAt", "erasedAt", "createdAt" }`.

Only people referenced by the exported projects are listed. Nothing that signs anyone in is included.

## project.json

`{ "project": { ...projects row }, "members": [{ "userId", "email", "name", "role", "createdAt" }] }`. Member roles: `manager`, `contributor`, `viewer`.

## Tables per project

Every table that belongs to a project is exported, scoped by the first of these columns it has: `project_id`, `proof_id`, `version_id`, `thread_id`, `comment_id`. In version 1 that is:

| File                      | Contents                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `folders.jsonl`           | Folders; `parent_id` nests them                                                                               |
| `proofs.jsonl`            | Proofs: name, kind, status, owner, current version, due date, lock                                            |
| `proof_versions.jsonl`    | Versions: number, `sha256`, `size`, `mime`, `format`, original name, note, uploader, media and color metadata |
| `threads.jsonl`           | Comment threads: version, page, annotation shape (normalized 0..1 coordinates), time range, status            |
| `comments.jsonl`          | Comments: author, body (Markdown), edit and deletion times                                                    |
| `comment_revisions.jsonl` | Earlier bodies of edited comments                                                                             |
| `comment_mentions.jsonl`  | Who each comment mentions                                                                                     |
| `participants.jsonl`      | Reviewers and their roles on each proof                                                                       |
| `proof_stages.jsonl`      | Review stages: rule, quorum, status, outcome, deadlines and reminders                                         |
| `decisions.jsonl`         | The append-only decision record, every column (see below)                                                     |

Tables added by later versions (workflow templates owned by a project, labels on proofs, activity) follow the same rules and appear when present. A reader should ignore files it doesn't know.

### Decision records

Each row is one decision as recorded, never edited: `decision` (`approved`, `approved_with_changes`, `changes_required`, `not_relevant`), `note`, the version's `version_number` and `version_sha256`, the stage, the reviewer (`principal_type`, `principal_id`, and the `principal_email_snapshot` and `principal_name_snapshot` taken at the time), `open_threads_count`, who recorded it on someone's behalf and why, `ip` and `user_agent` for staff decisions, `created_at`, and `superseded_by` when a later decision by the same person replaced it. Import keeps every column, so the records are identical.

## Originals

`originals/<version id>` holds the exact bytes uploaded. Its SHA-256 equals the version row's `sha256`; import refuses a project whose originals don't match. Previews are not included: they are prepared again from the originals.

## Not included

Password hashes, sessions, API tokens, two-factor secrets and recovery codes, invites, share links and guest sessions, notifications and push subscriptions, follow settings, the audit log, uploads in progress, render jobs, previews, the search index and organization settings. Columns that hold credentials or ciphertext bound to the exporting server (names ending in `_hash`, `_enc`, `token`, `secret`) are removed from every row, e.g. a project's OpenChat webhook URL.

## Import rules (`oproof import`)

1. Every entry is checked against `SHA256SUMS` first.
2. A project whose id already exists is skipped and reported; importing a file twice is safe.
3. People are matched by email. A user who has no account gets a deactivated account without a password, listed in the report. Guests are matched or created by email.
4. Ids are kept. Only ids of people (and labels) that matched existing ones by email (or name) are rewritten.
5. Originals are stored and checked against `sha256`; every version is queued to have its previews prepared.
6. Each project is imported in one database transaction: all of it, or none of it.

## Compatibility

Version 1 readers accept any `appVersion`. A new format version is introduced only for changes that an older reader would misread; adding a column or a table file is not one of them.
