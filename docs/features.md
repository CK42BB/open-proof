# Features

OpenProof is creative review and approval for teams of up to about 200 people. It runs as a single container that you host yourself. There is no paid tier and no "enterprise edition".

This page tours what's in the current build (milestone M5), then lists what's coming and what we deliberately don't build.

- [1. Comment on the exact spot](#1-comment-on-the-exact-spot)
- [2. Versions that remember](#2-versions-that-remember)
- [3. PDFs and large images](#3-pdfs-and-large-images)
- [4. Projects and uploads](#4-projects-and-uploads)
- [5. Safe by design](#5-safe-by-design)
- [6. Review and approve](#6-review-and-approve)
- [7. Clients review without an account](#7-clients-review-without-an-account)
- [8. Compare versions](#8-compare-versions)
- [9. Video and audio](#9-video-and-audio)
- [10. Find anything, label everything](#10-find-anything-label-everything)
- [11. Bring your history, connect your tools](#11-bring-your-history-connect-your-tools)
- [More screenshots](#more-screenshots)
- [Coming next](#coming-next)
- [What we deliberately don't do](#what-we-deliberately-dont-do)

> The screenshots show the built-in demo studio, Harrow & Pine, and its fictional clients. Run `oproof seed-demo` on an empty instance to explore it yourself.

---

## 1. Comment on the exact spot

![Viewer with comments](images/screenshots/viewer.png)

- **Tools:** pin (C), rectangle (R), ellipse (E), arrow (A), freehand (D) and, on PDFs, text highlight (T). Click or drag on the artwork, write the comment, post. Eight annotation colors.
- **Conversations:** reply, edit (the earlier text is kept), delete (a marker stays so the conversation still reads), resolve and reopen. Every comment is numbered, so "see #4" means something.
- **Internal or everyone:** mark a comment _Internal only_ for notes your client shouldn't see once external review arrives. Internal comments are dashed and carry a lock.
- **Live:** everyone in the project sees new comments and replies as they're posted, and screen readers announce them.
- **Keyboard and screen readers:** press Enter on the artwork for a crosshair, move it with the arrow keys and press Enter to place a comment. The comments panel lists everything on the canvas, in position order; J and K move between comments. Press `?` for every shortcut, and switch single-key shortcuts off if they get in your way.

Marks stay legible on any artwork: each one is drawn over a dark outline, and pins carry a white and black ring.

## 2. Versions that remember

![Comments carried to version 2](images/screenshots/versions.png)

Upload the next version from the viewer with **New version**. Comments that were still open move to it at the same spot, ghosted (dashed) until someone confirms them. If a page changed shape, a warning says the pin may need checking.

The uploader sees each carried comment and chooses: **carry**, **resolve**, or **leave it on the earlier version**. A carried comment is still one conversation: a reply on version 3 also shows on version 1, and resolving it resolves it everywhere.

Every version keeps its uploader, time, note, original file and SHA-256. Uploading a file identical to an earlier version is allowed but flagged ("identical to version 2").

## 3. PDFs and large images

![PDF catalogue with a comment](images/screenshots/pdf.png)

- **PDFs** render as vectors in the browser, so text stays crisp at any zoom. Only the visible part of the page is drawn, which keeps memory flat even at 3,200%. A page strip shows every page and how many open comments it has. Illustrator files saved with PDF compatibility open the same way.
- **Large images** (the demo poster is 19 megapixels; the tests use 40) are cut into Deep Zoom tiles, so zooming in loads only the detail you look at. Above 400% a minimap shows where you are.

![Zoomed in with the minimap](images/screenshots/zoom.png)

- **Backgrounds:** neutral gray (the default, so color isn't judged against a tint), dark gray, black, white or a checkerboard for transparency. Brand color never touches the artwork's surround.
- **File information:** dimensions, resolution, color mode, embedded ICC profile, bit depth, page size in millimetres and inches. CMYK files are labeled "on-screen color is approximate".

## 4. Projects and uploads

![A project folder](images/screenshots/project.png)

- **Projects** per client or campaign, with nested folders. People join a project as **manager** (people and settings), **contributor** (upload and comment) or **viewer** (look and download). Organization owners and admins can open every project.
- **Uploads** by button, drag-and-drop or paste. Uploads are resumable: pause them, or lose your connection, and they continue where they stopped.
- **Archive** a finished project to make it read-only and keep it out of the way.

## 5. Safe by design

- Every file is checked by its **contents**, never its name. An HTML file renamed `.png` is refused.
- Each file is prepared in a **separate worker process** with time, memory, pixel and page limits. The main server never opens it, so a damaged or hostile file can only fail its own job. Workers have no database access and no secrets.
- SVGs are drawn without scripts or external references and are never shown from the app's own address. Originals always download as attachments.
- A fuzz test runs 200 malformed files through the whole pipeline on every change (5,000 nightly).

## 6. Review and approve

![The review panel: two stages, who's deciding in each, and the decision record with the file's fingerprint](images/screenshots/review.png)

- **Send for review** from the proof: pick teammates or type any email, choose who decides (everyone, any one person, a decision maker, or a number of approvals), add a due date and a message.
- **Decisions:** Approved, Approved with changes, Changes required, or Not relevant, with an optional note. Approving while comments are open asks first.
- **The decision record** keeps every decision with who, when, the version and its SHA-256 fingerprint, and how many comments were open. Nothing in it is ever edited.
- **Stages:** Internal → Client → Legal, each with its own reviewers, rule and deadline; later stages start on their own or when you say. Save a set of stages as a **template**, or make one the default for a project or everyone, even starting the review the moment a file is uploaded.
- **Reminders** before, on and after the due date, and a nudge to the owner when a stage runs late. A decision someone gave you by phone or email can be **recorded on their behalf**, with the reason.
- **Approval certificate:** a PDF of every decision, stage and file fingerprint, with a link that checks it against the live record.
- **A new version reopens the review.** Approved proofs can be locked; managers unlock with a reason. Each proof has an **activity** timeline.
- **Notifications** by bell, email and on your devices; **My reviews** lists what's waiting for you, overdue first. Projects can post to an OpenChat channel.

## 7. Clients review without an account

| The first visit                                        | Deciding on a phone                             |
| ------------------------------------------------------ | ----------------------------------------------- |
| ![First-visit tips](images/screenshots/guest-tips.png) | ![Guest decision](images/screenshots/guest.png) |

- The email link opens the proof directly. Three short tips show where to comment, reply and decide.
- Guests see only comments meant for them, never internal notes or teammates hidden from guests.
- **Share links** for a proof or a whole folder, with a password and end date if you like. Visitors confirm their email with a code before they comment or decide, and turning a link off ends access at once.

## 8. Compare versions

![Swipe between v1 and v2 of the poster](images/screenshots/compare.png)

Side by side (zoom and pan together), overlay with an opacity slider, or a swipe divider you can drag or move with the arrow keys.

![The difference view: what changed between v1 and v2, with a list of the changed areas](images/screenshots/compare-difference.png)

**Difference** highlights every pixel that changed between two versions of an image or PDF page, with a sensitivity control, a plain summary ("About 3% of the page changed") and a list of the changed areas that zooms to each one. **Text changes** compares the words on each page of two PDF versions: removed words struck through on the older one, added words underlined on the newer one, and a list of every change with its page. Both work in the browser on the previews and text the server already prepared, and both can be used with the keyboard and a screen reader.

## 9. Video and audio

![A rectangle on one frame and a range comment on the timeline](images/screenshots/video.png)

![A range comment on an audio waveform](images/screenshots/audio.png)

Frame-accurate comments on video: draw on a paused frame, or comment on a range between in and out marks. SMPTE timecode (drop-frame when the file says so), frame numbers or seconds; J/K/L shuttle, frame steps, loops, scrub thumbnails on the timeline. Audio gets a zoomable waveform with range comments. Browsers do the decoding, so no codecs ship with the server; an ffmpeg your admin provides makes playable copies of formats browsers can't play, such as ProRes.

Photoshop files (.psd, .psb) are reviewed from their flattened image.

## 10. Find anything, label everything

| The quick switcher (Ctrl/⌘ K)                      | Search                                   |
| -------------------------------------------------- | ---------------------------------------- |
| ![Quick switcher](images/screenshots/switcher.png) | ![Search](images/screenshots/search.png) |

Press Ctrl+K (⌘K on a Mac) anywhere to jump to a project, a proof, a comment or a line of text inside a PDF. The search page lists everything that matches, with the matching words highlighted and a filter by project. Org-defined labels sort proofs across projects, and each project's page filters by them. Anyone with access can check an approval certificate against the live record on its verification page. Admins set the default workflow and reminders for everyone, and retention rules that archive quiet projects, remove previews of archived ones, and (only if you opt in) delete them; legal hold exempts a project.

## 11. Bring your history, connect your tools

| Import with a preview first              | Bots, webhooks and the chat command                  |
| ---------------------------------------- | ---------------------------------------------------- |
| ![Import](images/screenshots/import.png) | ![Integrations](images/screenshots/integrations.png) |

Bring existing work in from a .zip of your folders (files named `poster_v2`, `flyer-r3` or `card_003` become versions of one proof), or from Ziflow or Frame.io with your own account's credential. The preview shows what comes across, who becomes a guest and what can't come across, before anything is created. Comments keep their authors and times, and imported decisions stay on the record with the file's SHA-256. The report lists what was skipped and why, and one click undoes the whole import. See [moving to OpenProof](migration.md).

Scripts and CI use scoped API tokens and the `oproof upload` command (`--match-name` adds the next version to the right proof). Bots are accounts for services, with only the permissions you give them. Signed webhooks tell other systems when versions arrive, comments are posted or proofs are approved, with retries and a delivery log. In OpenChat, `/proof inbox` lists what's waiting for you, and `/proof approve` opens the proof ready to confirm.

## More screenshots

| Dark theme                           | On a phone                               | Keyboard placement                           |
| ------------------------------------ | ---------------------------------------- | -------------------------------------------- |
| ![Dark](images/screenshots/dark.png) | ![Mobile](images/screenshots/mobile.png) | ![Keyboard](images/screenshots/keyboard.png) |

| Projects                                     | Administration                         |
| -------------------------------------------- | -------------------------------------- |
| ![Projects](images/screenshots/projects.png) | ![Admin](images/screenshots/admin.png) |

## Coming next

| Milestone | What                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| M6        | Release 1.0: sample project and onboarding polish, installable web app, accessibility audit, security review, signed images and SBOM |

The [build plan](PLAN.md) has the details.

## What we deliberately don't do

- **No color-accurate or contract proofing claims.** Screens vary; OpenProof shows you the file faithfully in sRGB and tells you when color is approximate.
- **No bundled video codecs.** Browsers decode media; server conversion uses an ffmpeg your admin provides.
- **No calls home.** OpenProof makes no outbound requests unless you configure them.
