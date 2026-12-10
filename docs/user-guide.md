# User guide

This page shows how to review files in OpenProof: find your work, comment on it, send it for review, record decisions, and upload new versions. If someone sent you a review link and you don't have an account, start at [Reviewing as a guest](#reviewing-as-a-guest).

## Find your work

**Projects** lists every project you belong to. Open one to see its folders and proofs. Each proof card shows its current version, how many comments are still open, and whether the file is still being prepared.

If a project is missing, ask its manager to add you. Organization owners and admins can open every project.

### Quick switcher

A printable sheet of every shortcut is at **/shortcuts**.

Press **Ctrl+K** (**⌘K** on a Mac) anywhere, or select the search icon at the top of the menu. Type part of a project's name, a proof's name, words from a comment or text inside a PDF. Use the up and down arrows to choose and Enter to open; Esc closes it and takes you back where you were. A comment opens its proof with the conversation selected; PDF text opens the right page.

### Search

**Search** in the menu (or **See all results** in the quick switcher) shows up to 50 matches, best first: proof names and descriptions, comments and PDF text. Each result says what it is, where it is (project › proof, version, page or comment number) and shows the matching words highlighted. Pick a project to search only there. Search covers projects you belong to and reviews you take part in; internal comments only show up for your team.

### Labels

Labels such as "Print" or "Needs legal" sort proofs across projects. They show on proof cards as a colored dot and the label's name. In a project, **Filter by label** shows only the proofs in this folder with that label.

To label a proof, open it, select **File information** (the "i" button) and then **Change labels**. Anyone who can upload to the project can label its proofs. Admins create the labels themselves in **Administration → Labels**.

## Upload files

In a project, use **Upload files**, drag files onto the page, or paste them. Each file becomes a proof. You can upload JPEG, PNG, WebP, GIF, TIFF, AVIF, SVG and PDF files, .ai files saved with PDF compatibility, Photoshop files (.psd, .psb), video (MP4, MOV, M4V, WebM) and audio (MP3, M4A, AAC, WAV, OGG, Opus, FLAC).

Large uploads show their progress in the corner. Pause them if you need the bandwidth; if your connection drops, they continue where they stopped. A file takes a few seconds to prepare after it arrives.

## Review a file

Open a proof. The artwork is in the middle, the tools on the left and the comments on the right.

- **Zoom** with Ctrl/⌘ + scroll, a pinch, the + and − buttons, or the keys `+`, `−`, `0` (fit) and `1` (actual size).
- **Move around** by scrolling, by holding Space and dragging, or with the Pan tool (H).
- **Pages:** use the page strip, the page number box, or Page Up and Page Down.
- **Background:** pick neutral gray, dark gray, black, white or checkerboard from the menu at the top.
- **File information** (the ⓘ button) shows the size, color mode, color profile and resolution of the original.

## Comment

1. Pick a tool: Comment (C) for a pin, Rectangle (R), Ellipse (E), Arrow (A), Draw (D), or Highlight text (T) on PDFs.
2. Click or drag on the artwork.
3. Write what should change. Choose a color, and **Everyone** or **Internal only**.
4. Post with the button or Ctrl/⌘ + Enter.

For a note about the whole file, use **Comment on the whole proof** at the bottom of the panel.

**Mention someone** by typing `@` and the start of their name; pick them from the list with the arrow keys and Enter (or Tab). They're notified at once. In an internal comment, guests aren't offered.

**Formatting:** `**bold**`, `*italic*`, `` `code` ``, lines starting with `- ` for a list, and links (`https://…` or `[text](https://…)`). Comments are never shown as HTML, so anything else appears exactly as typed.

Hover over a pin (or focus it with Tab) to see the start of its comment without opening it.

**With the keyboard:** select the artwork (Tab), press Enter, move the crosshair with the arrow keys (Shift moves faster), and press Enter to place a pin. For a rectangle, ellipse or arrow, press Enter once for the first corner and again for the second.

## Video and audio

Your browser prepares a video's poster, scrub thumbnails and an audio file's waveform right after you upload it, so keep the page open for a few seconds. If you close it early, the next teammate who opens the proof finishes the job. Guests never wait on this.

- **Play** with the button or Space. **J**, **K** and **L** play backwards, pause and play; press J or L again to go faster. Hold K and press J or L to step one frame.
- **Step frames** with `,` and `.` (Shift: 10 frames), or with the arrow keys on the timeline.
- **Time display:** click the time to switch between timecode, frame numbers and seconds, or set it under **Settings → Appearance → Video times**. Drop-frame timecode (`;`) is used when the file says so.
- **Comment on a frame:** pause where you want and draw on the video like on an image; the comment belongs to that frame and shows only while it's on screen. **Comment on this frame** in the controls (or the box at the bottom of the comments panel, with **At …** ticked) leaves a comment on the moment without a position.
- **Comment on a range:** press **I** at the start and **O** at the end (or drag along the timeline), then **Comment on the range**. **Loop** plays the range over and over.
- **Find comments:** markers on the timeline show where they are (bars for ranges, dashed for internal ones). The comments panel sorts them by time; click one to jump there. `[` and `]` move to the previous and next comment.
- **Audio** shows a waveform you can zoom with Ctrl/⌘ + scroll or the + and − buttons.

If a video won't play, the message names the video format and what to do: usually export it as H.264 MP4 or VP9 WebM, try another browser, or ask your admin to set up ffmpeg so the server makes a playable copy. Variable-frame-rate files (common from phones) play fine; their frame numbers are approximate, so comments are kept by time.

Anyone who can see a video or audio proof can play it, even when downloading the original is off.

## Reply and resolve

Select a comment on the artwork or in the panel to open it. **Reply**, edit or delete your own comments, and **Resolve** when the change is done. Resolved comments move to the _Resolved_ tab, and you can reopen them there. J and K move to the next and previous open comment; in the panel, R resolves or reopens the selected one.

When every comment is resolved, the panel offers **Upload the next version**.

## Upload a new version

Use **New version** in the viewer, drop a file onto the viewer, or drop it onto the proof's card in the project. You can add a short note on what changed; reviewers see it with the version. When it's ready, OpenProof shows the comments that were still open on the previous version. They've already been carried to the same spots; for each one, choose:

- **Carry to this version:** keep it open here.
- **Resolve:** the new version fixes it.
- **Leave on the previous version:** it doesn't apply any more.

A warning appears when a page changed shape, because the pin may need moving. Carried comments are the same conversation: replies and resolving apply on every version.

Switch between versions with the version menu at the top. **Download** gets the original file of the version you're looking at.

## Projects and proof details

A project can name its **client** and a **due date**; both show on the project card. In a proof's **Edit details** you can set its description, its **owner** (anyone who works in the project) and its own due date. Late due dates show in bold.

## Send for review

Open a proof and select **Review**, then **Send for review**.

1. **Reviewers:** pick people from your team, or type any email address. People without an account review as guests: they get an email with a link that opens the proof directly.
2. **Who decides:** _Everyone must approve_, _One approval is enough_, _Only the decision maker decides_ (tick **Decides** next to that person), or a number of approvals.
3. Optional: a due date, and a message (what changed, what to look at).
4. **Send.**

Project managers can send any proof for review; contributors can send the proofs they uploaded. Use **Add reviewers** to ask more people while a review is running, and the **×** next to someone to remove them (guests lose access at once). The eye button hides an internal teammate from guests.

If your server can't send email, OpenProof shows a link for each guest to send yourself. People who open those links confirm their email with a code before they decide.

### Stages

Most reviews have one stage. For a multi-step approval (say **Internal**, then **Client**, then **Legal**), select **Add a stage** in the review sheet. Each stage has its own reviewers and its own rule; each person reviews in one stage. Later stages can have a deadline (hours after they start), and can start on their own when the stage before is approved, or wait until you select **Start** in the **Review** panel. Tick **Lock the proof once it's approved** on the last stage to stop changes after the final approval.

The **Review** panel lists the stages with where each one stands. While a review runs, **Change stages** lets you change the running stage's reviewers, rule and deadline and the stages still to come; **Skip** passes over a stage.

**Templates:** choose **Start from a template** to reuse a saved set of stages and reviewers, or open **More options → Save these stages as a template**. Project managers save templates for their project; admins can save them for everyone. A project (or the whole organization) can have a default template, applied to every new proof, and a template can start the review as soon as a file is uploaded. **More options** also sets what happens when a new version arrives: ask the current stage again (the default), start again from the first stage, or carry on.

**Reminders:** reviewers who haven't decided get a reminder a day before the due date, on the day, and every two days after it; if a stage is three days late, the proof's owner and the project's managers hear about it. Admins can change this schedule.

**Nudge reviewers** (managers, on a running stage) reminds everyone who hasn't decided yet, straight away. You can nudge once an hour; the activity timeline shows when you did. Automatic reminders still go out on their own schedule.

## Decisions

Reviewers see **Your decision on v3** under the artwork, with four choices: **Approved**, **Approved with changes**, **Changes required** and **Not relevant** (you're not the right person; you're left out of the count). Add a note if you like. You can change your decision while the review is open; the earlier one stays in the record, marked as replaced.

If comments are still open on the version, approving asks first: _"There are 3 open comments on this version."_ Choose **Approve anyway** or **Review open comments**.

The proof's status follows from the decisions: **In review**, **Changes required**, **Approved with changes** or **Approved**, shown with an icon and a label on the proof card and in the **Review** panel.

**The decision record** (Review panel) keeps every decision with who made it, when (UTC), the version number, the version's SHA-256 fingerprint (which identifies the exact file reviewed), and how many comments were open. It's never edited; a changed decision adds a new entry.

**New versions:** uploading a new version reopens the review on it, including after an approval, because an approval covers the version it was given on. Reviewers are asked again.

**Decisions given by phone or email:** if a reviewer tells you their decision outside OpenProof, select the phone button next to their name in the **Review** panel and record it, saying how they told you. The record shows the decision as theirs, _recorded by_ you, with your reason.

**Locked proofs** (approved and locked) can't take comments, versions or decisions. A stage can lock the proof when it approves it, and project managers can **Lock** an approved proof themselves. Project managers can unlock it with a reason. Both are kept in the audit log.

**Approval certificate:** **Review → Make certificate** downloads a PDF with every decision, the stages, each version's SHA-256 fingerprint and a thumbnail. Its footer has a link (**Check** in the panel) that shows the live record and says whether it still matches the certificate. Choose **Version N only** to cover just the current version. The certificate records decisions made in OpenProof; it is not an electronic signature.

**Activity** at the bottom of the **Review** panel lists everything that happened to the proof: uploads, comments, stages, decisions, locks, share links, labels and reminders. Guests don't see it.

## Verify an approval certificate

An approval certificate is a PDF of a proof's decisions, stages and version fingerprints (SHA-256). Its footer links to a verification page, `/verify/<certificate id>`. Open it while signed in to see the live record and one of two results:

- **This certificate matches the live record:** nothing on the record changed since the PDF was made.
- **The record has changed since this certificate was made:** a decision, a stage or a version was added or changed later. The page shows the record as it is now; the PDF shows it as it was.

Decisions recorded on someone's behalf say who recorded them and why; decisions brought in by an import are marked **Imported**. You can download the PDF again from the page. If the page says the certificate wasn't found, check the link, or ask the proof's owner to add you to the project.

## Share links

**Review → Share link → Create a link** makes a link anyone can open. To share everything in a folder (including proofs added later), open the folder and use **Share folder**. Choose whether visitors can comment, decide or download the original (only project managers can create links that allow decisions or downloads), and optionally add a password and an end date. Visitors who comment or decide give their name and confirm their email with a 6-digit code first. They never see internal comments.

The list shows how often each link was opened. **Turn off** ends access immediately, even for someone who has it open.

## Compare

With two or more versions, **Compare** shows them together:

- **Side by side:** zoom and move one, and the other follows.
- **Overlay:** the newer version over the older one, with an opacity slider.
- **Swipe:** drag the divider (or use the arrow keys on it) to reveal one version over the other.
- **Difference:** the newer version in dark gray, with every pixel that changed in a bright highlight. The panel says how much changed ("About 3% of the image changed") and lists each changed area with where it is. Select an area in the list to zoom to it; numbered outlines on the image match the list. Move **Sensitivity** down to ignore faint changes, such as slight color shifts, or up to catch them. Images, PDF pages and video poster frames work.
- **Text changes** (PDFs): compares the words on each page. Removed words are struck through on the older version, added words are underlined on the newer one, and the list names every change, for example _Page 2: "Spring" changed to "Summer"_. Select a change to go to its page and zoom to it. Pages that were added or removed are listed too.

Pick the versions with the A and B menus. PDF pages turn together.

Good to know:

- Difference works on the previews, so it sees what you see on screen, not the full-resolution file. When the two versions are different sizes, the older one is scaled to match the newer one first, and the panel says so; expect some highlight along edges in that case.
- Text changes compare page 1 with page 1, page 2 with page 2, and so on. If a page was inserted, the pages after it show as changed. Scanned PDFs have no text to compare; use Difference instead. Up to 100 pages and 5,000 words per page are compared, and the panel says when it stopped short.

## Notifications and My reviews

- **My reviews** lists proofs waiting for your decision, overdue first, then by due date.
- **The bell** shows mentions, replies, review requests, decisions, approvals and new versions. Select one to open it.
- **Email:** review requests and mentions arrive at once; everything else comes as a digest after the delay you choose. Turn email off, set quiet hours, or turn on notifications on this device in **Your account → Notifications**.
- **Follow:** you follow proofs you own or commented on. New versions and decisions on them notify you. Turn following on or off for one proof with the **Follow** switch in the proof's Info panel.
- **Mentions:** mention someone on the proof to notify them right away.

## Reviewing as a guest

When someone asks you to review, you get an email with a link. You don't need an account.

1. **Open the link.** The proof opens straight away. A few short tips show where to comment, reply and decide; skip them any time.
2. **Comment:** tap or click the design where something should change, write your comment and post it. Your comments show your name; the team sees them right away.
3. **Decide:** use the bar under the design. If comments are still open, you're asked to confirm.

The top of the page says who you're reviewing as. If that's not you, choose **Not you?**: this signs you out and lets you ask for your own invitation. Sometimes you're asked for a 6-digit code from your email before you decide; this keeps decisions trustworthy when a link has been forwarded.

Guests see the comments meant for them, never the team's internal notes. Downloading the original is off unless the team allowed it.

## API tokens

For scripts and the command-line tool, create a token in **Your account → API tokens**. Choose what it can do (for example only **Upload proofs and versions** for a build script) and when it expires. Copy it when it's shown: it isn't shown again. A token acts as you, so it can only reach what you can. Revoke it when it's no longer needed.

## The /proof command in chat

If your admin set it up, type `/proof inbox` in OpenChat to list the proofs waiting for your decision, with links. `/proof approve <link>` opens the proof with **Approved** ready; nothing is recorded until you choose it. The first time, the command asks you to connect your chat account: open the link, check the names, and choose **Connect**.

## Shortcuts

Press **Ctrl+K** (**⌘K** on a Mac) anywhere to open the quick switcher. Press `?` on any page for the shortcuts that work there; in the viewer, `?` shows the full list. Single-key shortcuts can be turned off there. On video and audio, J/K/L control playback, so `[` and `]` move between comments instead of J and K.
