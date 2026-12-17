// SPDX-License-Identifier: AGPL-3.0-only
// Difference view worker (PRD X-3): keeps the pixel work off the main thread. It holds one
// prepared pair (per-pixel delta + gray backdrop) so moving the sensitivity slider only
// re-thresholds, never re-reads the pixels.
import { prepare, runDiff, type Region, type Rgb } from '../lib/pixelDiff';

export type DiffRequest =
  | { type: 'load'; a: ArrayBuffer; b: ArrayBuffer; base: 'a' | 'b'; w: number; h: number }
  | { type: 'run'; id: number; threshold: number; color: Rgb };

export type DiffResponse =
  | { type: 'loaded' }
  | {
      type: 'result';
      id: number;
      pixels: ArrayBuffer;
      w: number;
      h: number;
      changed: number;
      total: number;
      regions: Region[];
      moreRegions: number;
    };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<DiffRequest>) => void) | null;
  postMessage(message: DiffResponse, transfer?: Transferable[]): void;
};

let state: { delta: Uint8Array; gray: Uint8Array; w: number; h: number } | null = null;

scope.onmessage = (e) => {
  // A dedicated worker only hears from the page that made it, whose messages carry an empty
  // origin; anything else, or anything not shaped like a request, is ignored.
  if (e.origin && e.origin !== self.location.origin) return;
  const msg = e.data;
  if (!msg || typeof msg !== 'object' || (msg.type !== 'load' && msg.type !== 'run')) return;
  if (msg.type === 'load') {
    const a = new Uint8ClampedArray(msg.a);
    const b = new Uint8ClampedArray(msg.b);
    state = { ...prepare(a, b, msg.base === 'a' ? a : b, msg.w, msg.h), w: msg.w, h: msg.h };
    scope.postMessage({ type: 'loaded' });
    return;
  }
  if (!state) return;
  const r = runDiff(state.delta, state.gray, state.w, state.h, msg.threshold, msg.color);
  const pixels = r.pixels.buffer as ArrayBuffer;
  scope.postMessage(
    {
      type: 'result',
      id: msg.id,
      pixels,
      w: r.w,
      h: r.h,
      changed: r.changed,
      total: r.total,
      regions: r.regions,
      moreRegions: r.moreRegions,
    },
    [pixels],
  );
};
