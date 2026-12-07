// SPDX-License-Identifier: AGPL-3.0-only
// Audio waveform (PRD V-5): mirrored min/max bars from the stored peaks, drawn for the visible
// window only, so zooming (Ctrl/⌘ + scroll, or the buttons) stays sharp. It sits inside the
// Timeline, which handles seeking, ranges, markers and the keyboard.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Peaks } from '@opensuite/proof-shared';
import { api } from '../../lib/api';

export function usePeaks(url: string | null) {
  const [peaks, setPeaks] = useState<Peaks | null>(null);
  useEffect(() => {
    if (!url) return setPeaks(null);
    let live = true;
    api
      .get<Peaks>(url.replace(/^\/api\/v1/, ''))
      .then((p) => live && setPeaks(p))
      .catch(() => live && setPeaks(null));
    return () => {
      live = false;
    };
  }, [url]);
  return peaks;
}

export function WaveformCanvas({
  peaks,
  from,
  to,
}: {
  peaks: Peaks | null;
  /** Visible window in milliseconds. */
  from: number;
  to: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = canvas.current!.parentElement!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.max(1, Math.round(size.w * dpr));
    c.height = Math.max(1, Math.round(size.h * dpr));
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const color = getComputedStyle(c).color;
    ctx.fillStyle = color;
    if (!peaks || !size.w) {
      ctx.fillRect(0, size.h / 2 - 0.5, size.w, 1);
      return;
    }
    const lanes = peaks.channels.length;
    const laneH = size.h / lanes;
    const bps = peaks.bucketsPerSecond;
    const span = Math.max(1, to - from);
    for (let l = 0; l < lanes; l++) {
      const ch = peaks.channels[l]!;
      const buckets = ch.length / 2;
      const mid = laneH * l + laneH / 2;
      const amp = laneH / 2 - 1;
      for (let x = 0; x < size.w; x++) {
        const a = Math.floor(((from + (x / size.w) * span) / 1000) * bps);
        const b = Math.max(a + 1, Math.floor(((from + ((x + 1) / size.w) * span) / 1000) * bps));
        let lo = 0;
        let hi = 0;
        for (let i = Math.max(0, a); i < Math.min(buckets, b); i++) {
          lo = Math.min(lo, ch[i * 2]!);
          hi = Math.max(hi, ch[i * 2 + 1]!);
        }
        const y1 = mid - (hi / 127) * amp;
        const y2 = mid - (lo / 127) * amp;
        ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
      }
    }
  }, [peaks, from, to, size]);

  return <canvas ref={canvas} className="waveform-canvas" aria-hidden="true" />;
}
