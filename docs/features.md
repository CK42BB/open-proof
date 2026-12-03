# Features

OpenProof is creative review and approval for teams of up to about 200 people. It runs as a single container that you host yourself. There is no paid tier and no "enterprise edition".

This page tours what's in the current release (milestone M1), then lists what's coming and what we deliberately don't build.

- [1. Comment on the exact spot](#1-comment-on-the-exact-spot)
- [2. Versions that remember](#2-versions-that-remember)
- [3. PDFs and large images](#3-pdfs-and-large-images)
- [4. Projects and uploads](#4-projects-and-uploads)
- [5. Safe by design](#5-safe-by-design)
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

## More screenshots

| Dark theme                           | On a phone                               | Keyboard placement                           |
| ------------------------------------ | ---------------------------------------- | -------------------------------------------- |
| ![Dark](images/screenshots/dark.png) | ![Mobile](images/screenshots/mobile.png) | ![Keyboard](images/screenshots/keyboard.png) |

| Projects                                     | Administration                         |
| -------------------------------------------- | -------------------------------------- |
| ![Projects](images/screenshots/projects.png) | ![Admin](images/screenshots/admin.png) |

## Coming next

| Milestone | What                                                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| M2        | External reviewers without accounts, share links, approval decisions with a record, notifications, compare (side by side, overlay, swipe) |
| M3        | Video and audio with frame-accurate comments, layered design files                                                                        |
| M4        | Multi-stage workflows, approval certificates, search, retention, backup and restore                                                       |
| M5        | Scoped API tokens, webhooks, a CLI uploader, importers from other proofing tools                                                          |

The [build plan](PLAN.md) has the details.

## What we deliberately don't do

- **No color-accurate or contract proofing claims.** Screens vary; OpenProof shows you the file faithfully in sRGB and tells you when color is approximate.
- **No bundled video codecs.** Browsers decode media; server conversion uses an ffmpeg your admin provides (M3).
- **No calls home.** OpenProof makes no outbound requests unless you configure them.
