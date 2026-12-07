// SPDX-License-Identifier: AGPL-3.0-only
// What the browser can't tell us about an MP4/MOV, read from the container with mp4box.js
// (BSD-3-Clause) over Range requests, without downloading the media: codec strings, the exact
// frame count and rate from the sample table, variable frame rate, rotation, and the start
// timecode and drop-frame flag from the timecode (tmcd) track. PRD §8.6, ADR 0008.
// Timecode sample description and sample format: Apple QuickTime File Format Specification,
// "Timecode Sample Description" and "Timecode Media"
// (developer.apple.com/documentation/quicktime-file-format); other boxes per ISO/IEC 14496-12.
import { createFile, MP4BoxBuffer, type Movie } from 'mp4box';
import { snapFps } from '@opensuite/proof-shared';

export interface Mp4Info {
  durationMs: number;
  video: null | {
    codec: string;
    width: number;
    height: number;
    frameCount: number;
    fpsNum: number;
    fpsDen: number;
    vfr: boolean;
    rotation: 0 | 90 | 180 | 270;
  };
  audio: null | { codec: string };
  /** Timecode track: frame number of the first frame, and the drop-frame flag. */
  timecode: null | { startFrame: number; dropFrame: boolean };
}

const CHUNK = 1024 * 1024;
const MAX_READ = 64 * 1024 * 1024;

async function readRange(url: string, start: number, end: number, signal?: AbortSignal) {
  const r = await fetch(url, {
    credentials: 'same-origin',
    headers: { Range: `bytes=${start}-${end}` },
    signal,
  });
  if (r.status !== 206 && r.status !== 200) throw new Error(`range ${r.status}`);
  const buf = await r.arrayBuffer();
  // A server that ignores Range sends the whole file from 0.
  return r.status === 200 ? buf.slice(start, end + 1) : buf;
}

/** Rotation from a track matrix (16.16 fixed point a, b, c, d). */
function rotationOf(m: ArrayLike<number>): 0 | 90 | 180 | 270 {
  const a = m[0]! / 65536;
  const b = m[1]! / 65536;
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  const n = ((deg % 360) + 360) % 360;
  return n === 90 ? 90 : n === 180 ? 180 : n === 270 ? 270 : 0;
}

export async function readMp4(url: string, size: number, signal?: AbortSignal) {
  const file = createFile();
  let info: Movie | null = null;
  file.onReady = (m: Movie) => {
    info = m;
  };
  file.onError = () => {};
  let pos = 0;
  let read = 0;
  while (!info && pos < size && read < MAX_READ) {
    const end = Math.min(size - 1, pos + CHUNK - 1);
    const buf = await readRange(url, pos, end, signal);
    read += buf.byteLength;
    const next = file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(buf, pos));
    pos = next > end ? next : end + 1;
  }
  if (!info) return null;
  const movie = info as Movie;
  file.flush();

  const v = movie.videoTracks[0];
  let video: Mp4Info['video'] = null;
  if (v) {
    const trak = file.getTrackById(v.id);
    const stts = trak.mdia.minf.stbl.stts;
    const deltas = stts.sample_deltas;
    const counts = stts.sample_counts;
    // Variable frame rate: more than one sample duration (the last sample is often short).
    const main = deltas.length ? deltas[0]! : 0;
    let vfr = false;
    for (let i = 0; i < deltas.length; i++) {
      const isLast = i === deltas.length - 1 && counts[i] === 1;
      if (!isLast && Math.abs(deltas[i]! - main) > main * 0.01) vfr = true;
    }
    const rate = main
      ? snapFps(v.timescale / main)
      : snapFps((v.nb_samples * v.timescale) / Math.max(1, v.duration));
    const rotation = rotationOf(v.matrix as unknown as ArrayLike<number>);
    const turned = rotation === 90 || rotation === 270;
    video = {
      codec: v.codec,
      width: turned ? v.track_height : v.track_width,
      height: turned ? v.track_width : v.track_height,
      frameCount: v.nb_samples,
      fpsNum: rate.num,
      fpsDen: rate.den,
      vfr,
      rotation,
    };
  }
  const a = movie.audioTracks[0];

  // Timecode track: sample entry flags (bit 0 = drop frame), then the first sample's frame number.
  let timecode: Mp4Info['timecode'] = null;
  const tc = movie.tracks.find((x) => x.codec === 'tmcd');
  if (tc) {
    try {
      const trak = file.getTrackById(tc.id);
      const entry = trak.mdia.minf.stbl.stsd.entries[0] as unknown as { data?: Uint8Array };
      const d = entry.data;
      // Sample entry data after data_reference_index: Reserved (4 bytes), then Flags (4 bytes).
      const flags = d && d.length >= 8 ? new DataView(d.buffer, d.byteOffset).getUint32(4) : 0;
      const stbl = trak.mdia.minf.stbl as unknown as {
        stco?: { chunk_offsets: number[] };
        co64?: { chunk_offsets: number[] };
      };
      const off = (stbl.stco ?? stbl.co64)?.chunk_offsets[0];
      let startFrame = 0;
      if (off !== undefined) {
        const s = await readRange(url, off, off + 3, signal);
        startFrame = new DataView(s).getUint32(0);
      }
      timecode = { startFrame, dropFrame: (flags & 1) === 1 };
    } catch {
      timecode = null;
    }
  }

  return {
    durationMs: Math.round((movie.duration / movie.timescale) * 1000),
    video,
    audio: a ? { codec: a.codec } : null,
    timecode,
  } satisfies Mp4Info;
}
