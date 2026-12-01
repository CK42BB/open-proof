# 8. Codec policy: browsers decode, admins opt in to ffmpeg

- **Status:** Proposed (from PRD §13; accept before M1)
- **Date:** 2026-12-01

## Context

Most video and audio formats people review (H.264, HEVC, AAC) are patent-encumbered. Shipping their decoders or encoders in a free image creates licensing obligations we can't meet for every user.

## Decision

- The default image contains **no video or audio decoders or encoders**.
- Posters, scrub sprites, metadata and waveforms are produced **client-side** from the browser's licensed decoders and uploaded as derivatives. Decisions always hash the source file, never a derivative.
- Server transcoding is available only with an **admin-supplied ffmpeg** (`OPROOF_FFMPEG_PATH`), producing royalty-free VP9/Opus WebM proxies.

## Consequences

- Formats a browser can't play (ProRes, DNxHR, HEVC in some browsers) need ffmpeg. The UI names the codec and the fix.
- The admin guide documents building a derived image with ffmpeg, and states that its licensing is the admin's responsibility.
