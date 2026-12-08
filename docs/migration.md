# Moving to OpenProof

Bring existing work in from a folder export or from another review service. Every import shows a **preview** first, creates nothing until you run it, writes a **report**, and can be **undone**. Imports are for admins: **Administration → Import**.

## From a .zip or a folder

Export your files with their folders, zip them, and upload the .zip.

- **Top-level folders become projects**, deeper folders become folders. Files at the top level go into a project named after the .zip. If everything is inside one folder (a zipped folder), that folder is skipped.
- **Versions are recognized by name.** `poster.png`, `poster_v2.png` and `poster_v10.png` become one proof with three versions, in that order. So do `flyer-r1.pdf` and `flyer-r3.pdf`, or `card_001.jpg` and `card_003.jpg`. Check the grouping in the preview (**Check how files were grouped**); change the patterns under **Version patterns** if your team names files differently. Each pattern is a regular expression with a `(?<name>…)` group and a `(?<n>…)` group, matched against the file name without its extension.
- Files are checked like uploads: a file we can't review (a `.txt`, a `.ai` saved without PDF compatibility) is skipped and listed in the report.
- Limits: up to 4 GB and 20,000 files per .zip; no single file larger than the upload limit. Password-protected entries, and paths that point outside the archive, are refused. A file that expands more than 200 times is treated as a ZIP bomb, and the whole archive is refused.
- **Larger exports:** whoever runs the server can import a folder directly:

  ```sh
  oproof import-folder /path/to/export            # shows the preview
  oproof import-folder /path/to/export --yes      # imports it
  ```

  Add `--email you@example.com` to import as a particular admin, or `--project <id>` to put everything in an existing project. The import then appears in **Administration → Import**, where you can undo it.

## From Ziflow

You need an API key from your Ziflow account (in Ziflow: your profile, then API keys). It's used only for this import, stored encrypted, and deleted when the import finishes (or after 7 days).

What comes across:

- Folders become projects (top level) and folders. On plans without folders, everything goes into one project.
- Each proof with all its versions, the original files, and every comment and reply with its author and time. Private comments stay internal. Resolved comments stay resolved.
- Decisions (approved, approved with changes, changes required, not relevant) per version, as **imported** records in a finished stage named after the Ziflow stage. They keep their original time, and each records the SHA-256 of the file as imported.

What doesn't, and why:

- **Website and other non-file proofs**: only files can be imported.
- **Versions whose download is turned off** in Ziflow: we can't fetch the file.
- **Exact positions of markers and drawings**: Ziflow doesn't document their coordinates. Those comments are pinned at the centre of the page, marked **approximate**, and drawings are noted as "(drawing not imported)".
- Pending decisions, checklists and Ziflow's own automation.

Using the API is subject to Ziflow's terms for your account.

## From Frame.io

Frame.io (V4) needs an access token from **your own** Adobe Developer Console project (an OAuth credential with access to Frame.io). For a long import, also give the refresh token, client ID and client secret, so the import can renew the token as it goes. We don't ship a client ID, and we use no Adobe software: only Frame.io's documented web API.

What comes across:

- Each project (with its workspace in the description), its folders, files and version stacks (a stack becomes one proof with its versions, oldest first).
- Comments with replies, authors and times; their position on the frame (anchors are exact), the frame or frame range on video, and the page on documents. Completed comments come in resolved.

What doesn't:

- Drawings on comments (their format isn't documented): the comment keeps its pin and says "(drawing not imported)".
- Approval statuses: Frame.io V4 doesn't document them, so imported proofs start as drafts.
- Files whose download is turned off.

## From Filestage

There's no Filestage importer. Filestage shares its API documentation under terms that don't fit an open-source importer. Download your files from Filestage (with their folders), zip them, and use the .zip import.

## Before you run it

The preview shows:

- **Projects**: tick the ones to bring in. Choose **Where**: a new project for each, or one existing project with a folder for each.
- **People**: everyone who commented or decided. People with an account here (same email address) are matched; everyone else becomes a guest. You can map anyone to an account by hand. The import sends no email to anyone.
- **What won't come across**, with how many and why.
- **Size** against the free disk space on the server.

## Afterwards

- The **report** lists what was created, what was skipped and why, comments placed approximately, and people from your team who have no account here yet (invite them; their imported comments stay with a guest of the same name).
- **Undo this import** removes everything it created: projects, proofs, comments, decisions, and guests nobody else invited. Anything people added to those proofs since is removed with them.
- If an import stops (the server restarted, the service had an outage), it continues from the first unfinished project: on its own after a restart, or with **Continue the import**. Nothing is duplicated.
