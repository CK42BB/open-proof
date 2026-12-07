# 14. Workflow and compliance policies not settled by the PRD

- **Status:** Proposed (drafted in M4, 2026-12-07; waiting for the owner)
- **Date:** 2026-12-07

## Context

Multi-stage workflows, templates, reminders, on-behalf decisions, locks, approval certificates, search, labels, activity, retention, backup, restore and export (PRD D-3, D-4, D-8–D-10, D-12, O-4, Q-3, Q-4, Q-6, C-3–C-8, Appendix A) needed answers the PRD doesn't give. Each choice is implemented and tested, and each is easy to change unless it says otherwise.

## Decisions

### Workflows

1. **One stage per person.** A participant belongs to one stage (`participants.stage_position`, one row per person per proof, as since M2). Putting the same person in two stages is refused with a plain message. Supporting it means moving participants to a per-stage table.
2. **Started stages stay in place.** While a review runs, stages that have run or are running keep their order and can't be removed. The running stage can change its rule, deadline and reviewers; finished stages keep their reviewers and decisions. "Review again" (after a review finished) starts over, so every stage can change then.
3. **Templates store stages as JSON** (`workflow_templates.stages_json`), not the PRD's `workflow_stages` table: templates are copied onto proofs when applied, never referenced afterwards, so editing a template never changes running reviews. Reviewers in templates who've since been deactivated are dropped when the template is applied.
4. **Defaults on upload.** A new proof gets its project's default template, otherwise the org's. The template's "start on upload" flag sends it for review at once, as the uploader, if the uploader may manage its review; otherwise the stages are only set up. Org templates belong to admins, project templates to that project's managers.
5. **Due dates.** The first stage takes the due date chosen when sending; later stages take theirs from their own deadline (hours after the stage starts). A stage that waits for its owner ("start when you say") gets its due date when it starts.
6. **Reminders.** Default schedule: a day before the due date, on it, every 48 hours after it (at most five times), and one escalation to the proof's owner and the project's managers after 72 hours. Only the latest reminder of each kind goes out (a server that was down sends one "overdue", not several), and none from before the stage started. A new due date or a new run of the stage starts the schedule again. Reminders always email (they're urgent notifications), even inside a reviewer's digest setting. The org sets the default; a stage can carry its own (API only for now).
7. **On-behalf decisions** are recorded by whoever may run the review (project managers, and contributors who own the proof), only for reviewers of the running stage, with a required reason ("how did they tell you?"). The record keeps the reviewer as the decider and adds the recorder and reason; IP and browser are the recorder's. The open-comments guard applies as if the reviewer had decided.
8. **Manual lock.** Project managers may lock a proof only when it's approved (or approved with changes); unlocking is unchanged (managers, with a reason). Both go to the audit log and the activity timeline.

### Records

9. **Two permitted changes to a decision row.** Besides `superseded_by`, retention truncates `ip` (IPv4 to /24, IPv6 to /48). The append-only test checks that these are the only two updates and that each sets only its one column.
10. **Certificates are files with a digest.** Each certificate is stored as a PDF with the SHA-256 of the record it shows (decisions incl. superseded ones, stages, version hashes; not IP addresses, which retention changes, nor display names, which people change). `/verify/<id>` shows the live record and whether it still matches. Only internal people with access to the proof can make, download or verify certificates (they show other reviewers' emails); "anyone with access" in Appendix A is read as "anyone internal with access". The PDF uses the standard Helvetica and Courier fonts: characters outside Windows-1252 print as "?", and the verification page shows them exactly. Times are UTC plus the creator's own time zone (there's no org time zone setting).
11. **The activity timeline is internal only** (guests get 401/404), so it can name everyone and show internal events. It's append-only like decisions, and it's a convenience: failing to record an entry never fails the action.

### Search and labels

12. **Search** uses SQLite FTS5 (unicode61, diacritics removed) or PostgreSQL `to_tsvector('simple', …)`: no stemming, so every language behaves the same and a prefix of the last word matches as you type. Only the current version's PDF text is indexed. Internal comments are searchable by every internal person who can see the project (they can read them anyway). Guests can't search. Results are filtered in SQL: the caller's projects (all for org admins) plus proofs they review.
13. **Labels** are org-wide, managed by admins, colored from annotation colors 1–7 (8 is white), and set by anyone who can edit a project's content.

### Retention and data

14. **Retention is off by default** except IP truncation (365 days). Auto-archive counts "activity" as anything in the activity timeline plus replies. Removing previews applies to projects archived for N days; unarchiving prepares them again. Deleting archived projects is opt-in and permanent. Legal hold (org admins only) exempts a project from preview removal and deletion; archiving still happens, because it loses nothing.
15. **Abandoned browser-made previews** (ADR 0008 attempts that never finished) are deleted once the version is ready, for versions from the last 7 days.
16. **Backup, restore, export and import** (built in M4, see `docs/export-format.md`):
    - Backups are logical (JSON Lines per table plus every stored file), so they work across SQLite and PostgreSQL and while the server runs (one consistent transaction). The generated secret goes into the backup with a warning.
    - Restore only into an empty instance (`--force` erases it), checks every checksum first, refuses backups from newer versions, and migrates older backups up. Forward references are filled in after all tables are in, rather than switching foreign keys off.
    - Export carries projects with originals, comments, stages, decisions and activity, never passwords, tokens, sessions, share links or encrypted columns. Import matches people by email; unknown people become deactivated accounts (keeping their ids when free), so decision records re-import identically. A project that already exists is skipped.
17. **Operations.** `/metrics` (Prometheus) is off unless `OPROOF_METRICS=true`, optionally behind `OPROOF_METRICS_TOKEN`, computed from the database on each scrape. `doctor` checks the clock only against services the admin configured (PostgreSQL, the sign-on provider), so it makes no new outbound calls. The general per-address request limit is configurable (`OPROOF_RATE_LIMIT_PER_MINUTE`, default 600).

### Compare

18. **Difference and text changes** run in the browser at preview resolution (capped at 2,048 px), from the older version to the newer one, after a 3 × 3 blur that removes compression noise; the default sensitivity is 90 %. Text changes compare page N with page N (moved pages aren't matched), with stated caps (100 pages, 5,000 words and 1,000 changes a page). Video compares poster frames only; synchronized video playback in Compare is deferred.

## Consequences

- Most choices are switches or constants. Reversing 1 is a migration; reversing 9 or 10 changes evidence and needs care.
- Templates, reminders and retention run in the server's own scheduler: one node, as everywhere else.
