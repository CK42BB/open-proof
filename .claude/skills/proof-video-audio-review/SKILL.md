---
name: proof-video-audio-review
description: Build OpenProof's frame-accurate video and audio review - client-side derivatives (metadata, poster, scrub sprites, waveform peaks) per the codec ADR, rational frame rates, SMPTE drop-frame timecode, frame-accurate seeking with requestVideoFrameCallback, time-range comments, J/K/L transport, waveform UI, optional ffmpeg proxies, and the cross-browser accuracy test matrix. Use for any work on video/audio proofs, timelines, timecode, or the derivatives API.
---

# Video and audio review

Read PRD F-6–F-8, V-4–V-5, A-2 and ADR 0008 first. Policy: **the browser decodes; the server never ships codecs.** Optional ffmpeg is admin-supplied.

## 1. Time model

- Frames are **integers**. Frame rate is **rational** `fps_num/fps_den` (e.g. 30000/1001, 24000/1001, 25/1). Never store float fps or float seconds as the anchor of a video comment.
- Video comments store `frameStart` (and `frameEnd` for ranges, inclusive). Audio comments store `msStart`/`msEnd`.
- `start_timecode` (from the container's tmcd track when available) offsets the **display** only.

**Tested reference implementation** (put it in `shared/src/timecode.ts`; this exact code passes round-trip tests for 29.97 DF, 59.94 DF, 23.976 and 25 fps over 200,000 frames):

```ts
export function framesToTimecode(
  frame: number,
  fpsNum: number,
  fpsDen: number,
  dropFrame: boolean,
): string {
  const nominal = Math.round(fpsNum / fpsDen);
  let f = frame;
  if (dropFrame) {
    const drop = Math.round(nominal / 15); // 2 @ 29.97, 4 @ 59.94
    const per10 = nominal * 600 - drop * 9; // frames per 10 minutes
    const perMin = nominal * 60 - drop; // frames per dropped minute
    const d = Math.floor(f / per10),
      m = f % per10;
    f += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / perMin) : 0);
  }
  const ff = f % nominal,
    s = Math.floor(f / nominal),
    p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}${dropFrame ? ';' : ':'}${p(ff)}`;
}
export function timecodeToFrames(tc: string, fpsNum: number, fpsDen: number): number {
  const dropFrame = tc.includes(';');
  const [hh, mm, ss, ff] = tc.split(/[:;]/).map(Number);
  const nominal = Math.round(fpsNum / fpsDen),
    totalMin = hh * 60 + mm;
  let frames = (hh * 3600 + mm * 60 + ss) * nominal + ff;
  if (dropFrame) frames -= Math.round(nominal / 15) * (totalMin - Math.floor(totalMin / 10));
  return frames;
}
/** Seek target: the middle of the frame avoids landing on the previous frame's boundary. */
export const frameToSeekTime = (frame: number, n: number, d: number) => ((frame + 0.5) * d) / n;
export const timeToFrame = (t: number, n: number, d: number) => Math.floor((t * n) / d + 1e-6);
```

- Drop-frame applies only to 29.97 and 59.94 when the source flags it (tmcd flag), or when the user picks DF display. Known values: frame 1800 @ 29.97 DF = `00:01:00;02`; frame 17982 = `00:10:00;00`.
- **Display options** (per user preference): Timecode, Frames, Seconds (`12.48 s`). Always show the frame number in the tooltip.

## 2. Frame-accurate playback

- The source of truth for "which frame is on screen" is `video.requestVideoFrameCallback((now, meta) => …)` → `meta.mediaTime`. Displayed frame = `timeToFrame(meta.mediaTime, n, d)`. **Never** use `video.currentTime` while playing (it drifts from the presented frame).
- **Seek to frame:** `video.currentTime = frameToSeekTime(f, n, d)`, then confirm in the next rVFC callback. If the presented frame ≠ f (some browsers snap to keyframes on fast seeks), nudge once by ±half a frame and accept. Log a metric if a mismatch remains.
- **Frame step:** pause, then seek to f ± 1 (Shift: ± 10).
- **J/K/L transport:**
  - K pauses;
  - L plays at 1×, 2×, 4× on repeated presses (cap at 2× where `playbackRate` > 2 glitches audio; mute above 2×);
  - J plays reverse by stepping frames at the shuttle rate on a timer (browsers don't play backwards) and stops at 0;
  - K+J / K+L step one frame.
- When the browser doesn't support rVFC (rare in current browsers), fall back to `currentTime` and show "frame accuracy limited in this browser" in the info panel.
- Loop range: an in/out range (I / O keys) loops playback for review.

## 3. Client-side derivatives (ADR 0008)

They run in the **uploader's browser** right after upload (so they're ready before anyone else opens the proof). If that tab closed early, the first **internal** viewer generates them. Guests never generate.

**Pipeline** (Web Worker + an offscreen `<video>`/`<audio>` in the page, since workers can't host media elements):

1. **Metadata:**
   - MP4/MOV: `mp4box.js` (BSD-3-Clause) parses the `moov` box from the first and last MB via Range requests. Read `timescale`, `duration`, video track `nb_samples`, sample durations (fps = samples × timescale / duration, snapped to the nearest standard rational within 0.1%), codec string, `tmcd` start timecode, rotation matrix.
   - WebM: `video.duration` plus the frame rate measured from rVFC over the first 60 frames, snapped to a standard rate.
2. **Playability:** `MediaSource.isTypeSupported(codecString)` / `video.canPlayType()`. Not playable → report `codec_unsupported_in_browser` with the codec name. Stop.
3. **Poster:** seek to 10% (or frame 0 for clips under 2 s) → `drawImage` to canvas → WebP.
4. **Scrub sprites:** 100 evenly spaced frames per sheet (10×10 grid, 160 px wide each), as many sheets as needed for 1 sprite per second up to 1,000 frames total. Sequential seeks, each waiting for `seeked` + rVFC. Report progress.
5. **Audio peaks:** `fetch` source → `decodeAudioData` (OfflineAudioContext) → per channel, min/max per bucket at 800 buckets per minute → `Int8Array` → JSON `{sampleRate, bucketsPerMin, channels:[[min,max,…]]}`. Files over 200 MB: decode in 30 s segments via Range + `MediaSource` where possible; otherwise peaks at lower resolution.
6. **Upload** to `POST /api/v1/versions/:id/derivatives`:
   - multipart: `metadata.json`, `poster.webp`, `sprites/*.webp`, `peaks.json`;
   - the request carries `derivativeToken`, issued with the version and scoped to that version, 24 h validity.
   - The server validates MIME, image dimensions, sprite count vs duration and peaks length vs duration, then stores with `produced_by='client:<userId>'`.

Derivatives are previews. Nothing about decisions or the record depends on them.

## 4. Optional server path (ffmpeg present)

- `ffprobe` → metadata (trust over client metadata when both exist).
- Proxies: VP9/Opus WebM 1080p (and 720p) when the browser can't play the source or the admin enables "Always create proxies". The viewer prefers the original when playable, otherwise the proxy.
- Poster, sprites and peaks via ffmpeg filters (`select`, `tile`; `astats` or raw PCM → peaks in Node). Same output formats as the client path, so the viewer doesn't care who produced them.

## 5. Time-anchored comments UI

**Timeline under the video:**

- frame-accurate playhead;
- comment markers (dot for an instant, bar for a range) colored by annotation color, with a dashed outline for internal threads;
- hover shows the sprite thumbnail and timecode;
- drag on the timeline creates a range;
- keyboard: `,`/`.` step frames, I/O set in/out, `C` comment at the current frame.

- Commenting **pauses** playback and captures the current frame. A drawn shape belongs to that frame. Shapes on video are shown only when the presented frame is inside [frameStart, frameEnd] (or ±0 for instants), during pause and playback.
- Thread list: sort by time by default; each row shows timecode + frame; click seeks to `frameStart` and pauses.
- **Audio:** waveform canvas (peaks drawn as mirrored min/max bars), click to seek, drag for range, zoomable (Ctrl/⌘-wheel), timecode in mm:ss.mmm. Range comments render as translucent bands.
- Safe-area guides (P1): overlay 9:16, 1:1, 4:5 and 16:9 frames plus title-safe (90%) and action-safe (93%), toggled with `G`.

## 6. Accessibility

- All transport controls are buttons with names and shortcuts. Timecode is announced on pause ("Paused at 00:00:12;14, frame 374").
- Comment markers are reachable via the thread list (equivalent), and the timeline has `role="slider"` with `aria-valuetext` = timecode.
- Captions: if the uploader attaches a WebVTT file (P1), render it with a `<track>`.

## 7. Test matrix (M3 exit criterion)

- **Fixtures** (original, generated with a scripted ffmpeg on the maintainer's machine, committed with `REUSE.toml` entries; each frame carries its burned-in frame number for visual verification): 23.976 (24000/1001), 25, 29.97 DF, 59.94 DF and a VFR phone clip.
- For each browser (Chromium, Firefox, WebKit) in Playwright:
  - seek to frames {0, 1, 2, 299, 1799, last}, read the presented frame via rVFC, assert equality, and OCR-free check by comparing a crop with the reference PNG for that frame (pixelmatch within tolerance);
  - create a comment at frame 1799 in one browser and open it in the other two: same frame displayed;
  - timecode display for 1800 @ 29.97 DF is `00:01:00;02`.
- VFR clips: assert that the UI labels them "variable frame rate — frame numbers are approximate" and anchors by time (ms) internally.
