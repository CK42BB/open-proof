// SPDX-License-Identifier: AGPL-3.0-only
// The exact frame duration and codec of a WebM/Matroska video track, from the published
// Matroska element specification (IETF RFC 9559): Segment → Tracks → TrackEntry →
// DefaultDuration (nanoseconds) and CodecID. Reads only the file's first bytes.

const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const DEFAULT_DURATION = 0x23e383;
const CODEC_ID = 0x86;
const CLUSTER = 0x1f43b675;

export interface WebmTrack {
  /** Nanoseconds per frame, when the muxer wrote it. */
  defaultDurationNs: number | null;
  codec: string | null;
}

/** A variable-length integer at `i`: its length and value (marker bit removed for sizes). */
function vint(b: Uint8Array, i: number, keepMarker: boolean) {
  const first = b[i];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || i + len > b.length) return null;
  let v = keepMarker ? first : first & (0xff >> len);
  let allOnes = v === 0xff >> len;
  for (let k = 1; k < len; k++) {
    v = v * 256 + b[i + k]!;
    if (b[i + k] !== 0xff) allOnes = false;
  }
  return { len, value: v, unknown: !keepMarker && allOnes };
}

function uint(b: Uint8Array, i: number, n: number) {
  let v = 0;
  for (let k = 0; k < n; k++) v = v * 256 + b[i + k]!;
  return v;
}

export function readWebmVideoTrack(b: Uint8Array): WebmTrack | null {
  // Walk the top level until Segment, then its children until Tracks.
  const walk = (
    start: number,
    end: number,
    onEl: (id: number, at: number, size: number) => boolean | void,
  ) => {
    let i = start;
    while (i < end) {
      const id = vint(b, i, true);
      if (!id) return;
      const size = vint(b, i + id.len, false);
      if (!size) return;
      const at = i + id.len + size.len;
      const len = size.unknown ? end - at : size.value;
      if (onEl(id.value, at, len) === true) return;
      i = at + len;
    }
  };
  let found: WebmTrack | null = null;
  walk(0, b.length, (id, at, size) => {
    if (id !== SEGMENT) return;
    walk(at, Math.min(b.length, at + size), (sid, sat, ssize) => {
      if (sid === CLUSTER) return true;
      if (sid !== TRACKS) return;
      walk(sat, Math.min(b.length, sat + ssize), (tid, tat, tsize) => {
        if (tid !== TRACK_ENTRY) return;
        let type = 0;
        let dur: number | null = null;
        let codec: string | null = null;
        walk(tat, Math.min(b.length, tat + tsize), (eid, eat, esize) => {
          if (eid === TRACK_TYPE) type = uint(b, eat, esize);
          else if (eid === DEFAULT_DURATION) dur = uint(b, eat, esize);
          else if (eid === CODEC_ID)
            codec = new TextDecoder().decode(b.subarray(eat, eat + esize)).replace(/\0+$/, '');
        });
        if (type === 1 && !found) found = { defaultDurationNs: dur, codec };
      });
      return true;
    });
    return true;
  });
  return found;
}

/** Matroska codec IDs → the names the rest of the app uses. */
export const webmCodec = (id: string | null) =>
  id === 'V_VP9'
    ? 'vp9'
    : id === 'V_VP8'
      ? 'vp8'
      : id === 'V_AV1'
        ? 'av1'
        : (id?.toLowerCase() ?? null);
