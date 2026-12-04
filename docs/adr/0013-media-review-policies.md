# 13. Media review policies not settled by the PRD

- **Status:** Proposed (drafted in M3, 2026-12-04; waiting for the owner)
- **Date:** 2026-12-04

## Context

Building video, audio and PSD review (PRD F-5–F-8, V-4–V-6, A-2) under ADR 0008 (browsers decode; admins opt in to ffmpeg) needed answers the PRD, ADR 0008 and the `proof-video-audio-review` skill don't give, or give differently. Each choice is implemented and tested, and each is easy to change.

## Decisions

1. **Who prepares previews.** Any internal person who can see the proof may send client-side previews while a version waits for them (`needs_client`), authorized by their session. The skill describes a separate 24-hour `derivativeToken`; a session plus view access gives the same scope with one less secret. Guests never prepare previews.
2. **Playing is viewing.** Video and audio play from the original through `GET /versions/:id/play` (inline, byte ranges), which needs view access only. Turning guest downloads off removes the download button and the attachment route, but anyone who can play a file can capture it; the same is true of image previews. The admin and user guides say so.
3. **Previews are WebP or JPEG.** Safari can't encode WebP from a canvas, so a version's poster and scrub sheets may be JPEG. The server checks image sizes from file headers and never decodes them (ADR 0007).
4. **Waveforms only for audio, up to 200 MB.** Video shows scrub thumbnails instead. Audio over 200 MB isn't decoded in the browser (memory); it plays and takes comments without a waveform. ffmpeg, when configured, has no such limit.
5. **The frame on screen is the rounded presented-frame timestamp.** Browsers truncate `mediaTime` (WebM to the millisecond, Chromium to the microsecond), so flooring it shows the previous frame. `presentedFrame()` rounds; seeks still aim at the middle of a frame.
6. **Frame rates come from the container when it says.** MP4/MOV: the sample table (exact frame count, VFR when sample durations differ by more than 1%). WebM: `DefaultDuration`. Otherwise it's measured while playing, counting frames per gap over 120 frames. Drop-frame timecode is shown only when the container's timecode track flags it; there's no manual drop-frame switch.
7. **Variable frame rate.** Comments store the frame and the time; the player and the info panel say frame numbers are approximate.
8. **Timed comments carry forward clamped and flagged.** When the new version's frame rate differs, or its length differs by more than 1%, carried comments are clamped to the new length and marked "position may have changed".
9. **One browser can't play it, another can.** A version whose codec the preparing browser can't decode is marked failed (`codec_unsupported_in_browser`, naming the codec and browser). A browser that can play it may still prepare it later.
10. **Shortcuts on video and audio.** J/K/L are the transport (as in editing tools), so "next/previous comment" moves to `]` and `[` there. The single-key shortcut switch turns them all off.
11. **Server path (ffmpeg configured).** A WebM proxy (VP9 1080p, Opus 128k) is made when the admin sets `OPROOF_ALWAYS_PROXY`, or when the video or audio codec isn't one browsers play (`BROWSER_SAFE_CODECS`). A missing encoder fails the job with `needs_ffmpeg` rather than skipping the proxy. VFR is flagged when ffprobe's average and nominal rates differ by more than 0.5%. Every ffmpeg call writes progress to a pipe, so ffmpeg exits if the isolated worker is killed.
12. **PSD.** A PSD fails with `psd_no_composite` only when it has no composite image or says its merged data isn't real (saved without Maximize Compatibility); files without that flag are trusted.

## Consequences

- Without ffmpeg, a video is reviewable once one teammate's browser has opened it (usually the uploader's, seconds after upload). The proof says so while it waits.
- Reversing 1 means adding a token column and a route parameter; reversing 2 needs a proxy-only playback mode and isn't planned.
