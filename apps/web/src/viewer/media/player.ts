// SPDX-License-Identifier: AGPL-3.0-only
// The media clock for video and audio proofs (PRD V-4, V-5). The frame on screen comes from
// requestVideoFrameCallback's mediaTime, never from currentTime while playing (which drifts
// from the presented frame). Seeks aim at the middle of a frame and are confirmed by the next
// presented frame. J/K/L shuttle, frame steps, rates and an in/out loop live here too.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  frameToMs,
  frameToSeekTime,
  presentedFrame,
  timeToFrame,
  type Version,
} from '@opensuite/proof-shared';

export interface PlayerState {
  /** Presented frame (video), or the frame at the current time for VFR. */
  frame: number;
  /** Current time in milliseconds (audio, VFR video, display). */
  ms: number;
  playing: boolean;
  /** Signed shuttle speed: J (−) and L (+); 0 when paused or playing normally via Space. */
  shuttle: number;
  rate: number;
  muted: boolean;
  volume: number;
  /** In/out marks: frames for video, milliseconds for audio. */
  inPoint: number | null;
  outPoint: number | null;
  loop: boolean;
  ready: boolean;
  error: string | null;
  /** requestVideoFrameCallback is available (frame-exact display). */
  frameAccurate: boolean;
}

export interface Player {
  el: HTMLMediaElement;
  isVideo: boolean;
  vfr: boolean;
  fpsNum: number;
  fpsDen: number;
  frameCount: number;
  durationMs: number;
  state: PlayerState;
  toggle(): void;
  play(): void;
  pause(): void;
  seekFrame(f: number): void;
  seekMs(ms: number): void;
  /** The live position (frames for video, ms for audio), not the last render's. */
  position(): number;
  step(n: number): void;
  /** J (−1) / K (0) / L (+1); returns the new signed speed. */
  shuttle(dir: -1 | 0 | 1): number;
  setRate(r: number): void;
  setMuted(m: boolean): void;
  setVolume(v: number): void;
  markIn(): void;
  markOut(): void;
  clearMarks(): void;
  setLoop(on: boolean): void;
  /** Set a range from the timeline (frames for video, ms for audio). */
  setRange(a: number, b: number): void;
}

const SPEEDS = [1, 2, 4];

export function usePlayer(version: Version, src: string): Player {
  const media = version.media!;
  const isVideo = version.viewer === 'video' && media.hasVideo;
  const fpsNum = media.fpsNum ?? 1000;
  const fpsDen = media.fpsDen ?? 1;
  const durationMs = media.durationMs;
  const frameCount =
    media.frameCount ?? Math.max(1, Math.round((durationMs * fpsNum) / (1000 * fpsDen)));
  const el = useMemo(() => {
    const e = document.createElement(isVideo ? 'video' : 'audio');
    e.preload = 'auto';
    (e as HTMLVideoElement).playsInline = true;
    e.className = isVideo ? 'stage-video' : 'stage-audio';
    e.setAttribute('aria-hidden', 'true');
    e.tabIndex = -1;
    return e;
  }, [isVideo, version.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [state, setState] = useState<PlayerState>({
    frame: 0,
    ms: 0,
    playing: false,
    shuttle: 0,
    rate: 1,
    muted: false,
    volume: 1,
    inPoint: null,
    outPoint: null,
    loop: false,
    ready: false,
    error: null,
    frameAccurate: isVideo && 'requestVideoFrameCallback' in HTMLVideoElement.prototype,
  });
  const st = useRef(state);
  st.current = state;
  const patch = (p: Partial<PlayerState>) => setState((s) => ({ ...s, ...p }));
  const reverse = useRef<number | null>(null);
  const wanted = useRef<number | null>(null);
  const issued = useRef<number | null>(null);
  const retries = useRef(0);
  const settled = useRef<{ frame: number; at: number } | null>(null);
  /** The presented frame, updated as it's presented (state lags a render behind). */
  const live = useRef(0);

  const clampFrame = (f: number) => Math.max(0, Math.min(frameCount - 1, Math.round(f)));
  const msToFrame = (ms: number) => clampFrame(timeToFrame(ms / 1000, fpsNum, fpsDen));

  useEffect(() => {
    el.src = src;
    const onMeta = () => patch({ ready: true });
    const onErr = () => patch({ error: el.error?.message || 'error' });
    const onPlay = () => patch({ playing: true });
    const onPause = () => patch({ playing: !!reverse.current });
    const onVol = () => patch({ muted: el.muted, volume: el.volume });
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('error', onErr);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('volumechange', onVol);
    // When a seek finishes somewhere other than the newest target (a newer seek was queued, or
    // the browser dropped one issued mid-seek), seek again, a few times at most.
    // A finished seek at the target settles it: that frame is the one on screen. (WebKit may not
    // call back for it, and may first call back with a frame from before the seek.)
    const onSeeked = () => {
      const want = wanted.current;
      if (!isVideo || want === null) return;
      const at = timeToFrame(el.currentTime, fpsNum, fpsDen);
      if (at !== want && retries.current < 3) {
        retries.current++;
        issued.current = want;
        el.currentTime = frameToSeekTime(want, fpsNum, fpsDen);
        return;
      }
      wanted.current = null;
      live.current = at;
      settled.current = { frame: at, at: performance.now() };
      patch({ frame: at, ms: frameToMs(at, fpsNum, fpsDen) });
    };
    el.addEventListener('seeked', onSeeked);

    let stop = false;
    let raf = 0;
    const loopCheck = (frame: number, ms: number) => {
      const s = st.current;
      if (!s.loop || s.inPoint === null || s.outPoint === null || el.paused) return;
      const pos = isVideo ? frame : ms;
      if (pos > s.outPoint || pos < s.inPoint) {
        el.currentTime = isVideo ? frameToSeekTime(s.inPoint, fpsNum, fpsDen) : s.inPoint / 1000;
      }
    };
    if (isVideo && 'requestVideoFrameCallback' in el) {
      const v = el as HTMLVideoElement;
      const tick = (_now: number, meta: VideoFrameCallbackMetadata) => {
        if (stop) return;
        const frame = clampFrame(presentedFrame(meta.mediaTime, fpsNum, fpsDen));
        const ms = meta.mediaTime * 1000;
        // Paused: a callback that disagrees with a seek that just settled is from before it.
        const st8 = settled.current;
        const stale =
          v.paused &&
          (wanted.current !== null ||
            (st8 !== null && st8.frame !== frame && performance.now() - st8.at < 500));
        if (!stale) {
          live.current = frame;
          patch({ frame, ms });
        }
        loopCheck(frame, ms);
        v.requestVideoFrameCallback(tick);
      };
      v.requestVideoFrameCallback(tick);
    } else {
      // Audio, or no rVFC: follow currentTime every animation frame.
      const tick = () => {
        if (stop) return;
        const ms = el.currentTime * 1000;
        const frame = msToFrame(ms);
        if (ms !== st.current.ms) patch({ frame, ms });
        loopCheck(frame, ms);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      if (reverse.current) clearInterval(reverse.current);
      el.pause();
      el.removeAttribute('src');
      el.load();
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('error', onErr);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('volumechange', onVol);
      el.removeEventListener('seeked', onSeeked);
    };
  }, [el, src]); // eslint-disable-line react-hooks/exhaustive-deps

  const stopReverse = () => {
    if (reverse.current) clearInterval(reverse.current);
    reverse.current = null;
  };

  const player: Player = {
    el,
    isVideo,
    vfr: media.vfr,
    fpsNum,
    fpsDen,
    frameCount,
    durationMs,
    state,
    play() {
      stopReverse();
      el.playbackRate = st.current.rate;
      void el.play().catch(() => {});
      patch({ shuttle: 0 });
    },
    pause() {
      stopReverse();
      el.pause();
      patch({ shuttle: 0, playing: false });
    },
    toggle() {
      if (el.paused && !reverse.current) player.play();
      else player.pause();
    },
    seekFrame(f) {
      const frame = clampFrame(f);
      wanted.current = frame;
      retries.current = 0;
      // One seek at a time: a newer target waits for the current seek, then goes (WebKit drops
      // a seek issued while another is in flight).
      if (!el.seeking) {
        issued.current = frame;
        el.currentTime = frameToSeekTime(frame, fpsNum, fpsDen);
      }
      if (!isVideo || !state.frameAccurate) patch({ frame, ms: frameToMs(frame, fpsNum, fpsDen) });
    },
    seekMs(ms) {
      const t = Math.max(0, Math.min(durationMs, ms));
      if (isVideo) return player.seekFrame(msToFrame(t));
      el.currentTime = t / 1000;
      patch({ ms: t });
    },
    position() {
      return isVideo ? (wanted.current ?? live.current) : el.currentTime * 1000;
    },
    step(n) {
      player.pause();
      if (isVideo) player.seekFrame(player.position() + n);
      else player.seekMs(player.position() + n * 100);
    },
    shuttle(dir) {
      const s = st.current;
      if (dir === 0) {
        player.pause();
        return 0;
      }
      const same = Math.sign(s.shuttle) === dir;
      const speed = same
        ? SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(Math.abs(s.shuttle)) + 1)]!
        : 1;
      stopReverse();
      if (dir > 0) {
        el.playbackRate = speed;
        // Audio above 2× glitches in some browsers: mute it.
        el.muted = speed > 2 ? true : st.current.muted;
        void el.play().catch(() => {});
        patch({ shuttle: speed });
        return speed;
      }
      // Browsers don't play backwards: step back on a timer.
      el.pause();
      const fps = fpsNum / fpsDen;
      const hz = 15;
      const per = isVideo ? Math.max(1, Math.round((speed * fps) / hz)) : 0;
      reverse.current = window.setInterval(() => {
        const cur = st.current;
        if (isVideo) {
          if (cur.frame <= 0) return player.pause();
          player.seekFrame(cur.frame - per);
        } else {
          if (cur.ms <= 0) return player.pause();
          player.seekMs(cur.ms - (1000 / hz) * speed);
        }
      }, 1000 / hz);
      patch({ shuttle: -speed, playing: true });
      return -speed;
    },
    setRate(r) {
      el.playbackRate = r;
      patch({ rate: r });
    },
    setMuted(m) {
      el.muted = m;
    },
    setVolume(v) {
      el.volume = v;
      el.muted = v === 0;
    },
    markIn() {
      const pos = Math.round(player.position());
      const out = st.current.outPoint;
      patch({ inPoint: pos, outPoint: out !== null && out < pos ? null : out });
    },
    markOut() {
      const pos = Math.round(player.position());
      const inP = st.current.inPoint;
      patch({ outPoint: pos, inPoint: inP !== null && inP > pos ? null : inP });
    },
    clearMarks() {
      patch({ inPoint: null, outPoint: null, loop: false });
    },
    setLoop(on) {
      patch({ loop: on });
    },
    setRange(a, b) {
      patch({ inPoint: Math.min(a, b), outPoint: Math.max(a, b) });
    },
  };
  return player;
}

/** The anchor a new comment gets now: the marked range if there is one, else this moment. */
export function anchorOf(p: Player): {
  frames?: { start: number; end: number };
  ms?: { start: number; end: number };
} {
  const s = p.state;
  const range = s.inPoint !== null && s.outPoint !== null;
  if (p.isVideo) {
    const frames = range
      ? { start: s.inPoint!, end: s.outPoint! }
      : { start: s.frame, end: s.frame };
    if (!p.vfr) return { frames };
    // Variable frame rate: frame numbers are approximate, so the time anchors it (PRD A-2).
    const toMs = (f: number) => Math.round(frameToMs(f, p.fpsNum, p.fpsDen));
    return { frames, ms: { start: toMs(frames.start), end: toMs(frames.end) } };
  }
  const ms = range
    ? { start: s.inPoint!, end: s.outPoint! }
    : { start: Math.round(s.ms), end: Math.round(s.ms) };
  return { ms };
}
