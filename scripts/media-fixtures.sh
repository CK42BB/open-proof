#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Regenerates the frame-accuracy fixtures in e2e/fixtures/media (M3 exit test). Every frame
# carries its own frame number as a 16-bit barcode in the top strip (one 40 px block per bit,
# least significant first; white = 1), so tests read the presented frame from pixels, no OCR.
# Royalty-free codecs only (VP9 + Opus). Needs ffmpeg with libvpx-vp9 and libopus.
set -euo pipefail
out="$(cd "$(dirname "$0")/.." && pwd)/e2e/fixtures/media"
mkdir -p "$out"
FRAMES=1810
barcode="lum='if(mod(floor(N/pow(2,floor(X/40))),2),235,16)':cb=128:cr=128"

clip() { # rate container extra-args... output
  local rate="$1" file="$2"; shift 2
  ffmpeg -nostdin -hide_banner -loglevel error -y \
    -f lavfi -i "testsrc2=s=320x180:r=${rate}" \
    -f lavfi -i "color=c=gray:s=640x40:r=${rate},format=yuv444p,geq=${barcode}" \
    -f lavfi -i "sine=frequency=440:sample_rate=48000" \
    -f lavfi -i "color=c=0x404040:s=640x360:r=${rate}" \
    -filter_complex "[3][0]overlay=160:120:shortest=1[b];[b][1]overlay=0:0:shortest=1,format=yuv420p[v]" \
    -map '[v]' -map 2:a -frames:v "$FRAMES" -shortest \
    -c:v libvpx-vp9 -b:v 0 -crf 45 -deadline good -cpu-used 5 -row-mt 1 -g 30 \
    -c:a libopus -b:a 48k "$@" "$out/$file"
}

# 29.97 drop-frame, MP4 with a timecode track flagged drop-frame (starts at 00:00:00;00).
clip 30000/1001 df2997.mp4 -timecode '00:00:00;00' -movflags +faststart
# 23.976, WebM (frame rate measured in the browser).
clip 24000/1001 f23976.webm
ls -l "$out"
