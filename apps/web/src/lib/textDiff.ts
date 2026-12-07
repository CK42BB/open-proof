// SPDX-License-Identifier: AGPL-3.0-only
// Word-by-word text diff for Compare (PRD X-4). Pure: no DOM, no fetches, so it's unit-tested
// on its own. The diff is Myers' O((N+M)·D) algorithm on word tokens, with the common prefix
// and suffix trimmed first and hard caps on words and edits, so a 300-page catalogue can't
// lock the tab.

/** A rectangle in page units (top-left origin). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The text layer JSON the server writes for each PDF page (`text_layer` rendition). */
export interface TextLayerJson {
  w: number;
  h: number;
  /** pdf.js viewport transform: PDF user space → page units. */
  viewport: number[];
  items: Array<{ str: string; t: number[]; w: number; h: number }>;
}

export interface Word {
  text: string;
  /** Where the word sits on the page, in page units. Null when the layer has no geometry. */
  box: Box | null;
}

/** A run of changed words: `[aStart, aEnd)` in the old list, `[bStart, bEnd)` in the new one. */
export interface Hunk {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

export interface WordDiff {
  hunks: Hunk[];
  /** Only the first `maxWords` words of a side were compared. */
  truncated: boolean;
  /** More than `maxEdits` words changed, so no word-level result (hunks is empty). */
  tooMany: boolean;
}

export const MAX_WORDS = 5000;
export const MAX_EDITS = 1000;

const apply = (m: number[], x: number, y: number) => ({
  x: m[0]! * x + m[2]! * y + m[4]!,
  y: m[1]! * x + m[3]! * y + m[5]!,
});

/**
 * Split a text layer into words with approximate boxes. A text item's width is shared among
 * its characters evenly, which is close enough to outline a word for a reviewer.
 */
export function wordsFromLayer(layer: TextLayerJson): Word[] {
  const out: Word[] = [];
  const vp = layer.viewport?.length === 6 ? layer.viewport : null;
  for (const it of layer.items ?? []) {
    const str = it.str ?? '';
    const t = it.t?.length === 6 ? it.t : null;
    // Unit vectors along and across the text direction, in PDF user space.
    const len = t ? Math.hypot(t[0]!, t[1]!) : 0;
    const along = len > 0 ? { x: t![0]! / len, y: t![1]! / len } : { x: 1, y: 0 };
    const up = { x: -along.y, y: along.x };
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(str))) {
      let box: Box | null = null;
      if (t && vp && str.length > 0) {
        const s = (it.w * m.index) / str.length;
        const e = (it.w * (m.index + m[0].length)) / str.length;
        const lo = -0.2 * it.h;
        const hi = 0.95 * it.h;
        const corners = [
          [s, lo],
          [e, lo],
          [s, hi],
          [e, hi],
        ].map(([a, u]) =>
          apply(vp, t[4]! + along.x * a! + up.x * u!, t[5]! + along.y * a! + up.y * u!),
        );
        const xs = corners.map((c) => c.x);
        const ys = corners.map((c) => c.y);
        const x0 = Math.min(...xs);
        const y0 = Math.min(...ys);
        box = { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
      }
      out.push({ text: m[0], box });
    }
  }
  return out;
}

/** Split plain text into words (tests and callers without geometry). */
export const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

type Edit = 0 | 1 | 2; // equal, removed, added

/**
 * Myers' shortest edit script between two integer sequences. Returns the edits in order, or
 * null when more than `maxD` insertions plus deletions are needed. Memory is O(D²).
 */
export function myers(a: ArrayLike<number>, b: ArrayLike<number>, maxD: number): Edit[] | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  const limit = Math.min(max, maxD);
  outer: for (let d = 0; d <= limit; d++) {
    // Window k ∈ [-d-1, d+1] of the state before step d, at index k + d + 1.
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!)
          ? v[off + k + 1]!
          : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break outer;
      }
    }
  }
  if (found < 0) return null;
  const edits: Edit[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const w = trace[d]!;
    const get = (k: number) => w[k + d + 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && get(k - 1) < get(k + 1)) ? k + 1 : k - 1;
    const prevX = get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      edits.push(0);
      x--;
      y--;
    }
    edits.push(x === prevX ? 2 : 1);
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    edits.push(0);
    x--;
    y--;
  }
  return edits.reverse();
}

/** Compare two word lists and group the changes into hunks. */
export function diffWords(
  oldWords: readonly string[],
  newWords: readonly string[],
  opts: { maxWords?: number; maxEdits?: number } = {},
): WordDiff {
  const maxWords = opts.maxWords ?? MAX_WORDS;
  const maxEdits = opts.maxEdits ?? MAX_EDITS;
  const truncated = oldWords.length > maxWords || newWords.length > maxWords;
  const a = oldWords.slice(0, maxWords);
  const b = newWords.slice(0, maxWords);
  // Trim what's the same at both ends: most proof rounds change a few words.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  )
    suf++;
  const ids = new Map<string, number>();
  const id = (s: string) => {
    let n = ids.get(s);
    if (n === undefined) ids.set(s, (n = ids.size));
    return n;
  };
  const ma = Int32Array.from(a.slice(pre, a.length - suf), id);
  const mb = Int32Array.from(b.slice(pre, b.length - suf), id);
  const edits = myers(ma, mb, maxEdits);
  if (!edits) return { hunks: [], truncated, tooMany: true };
  const hunks: Hunk[] = [];
  let i = pre;
  let j = pre;
  let open: Hunk | null = null;
  for (const e of edits) {
    if (e === 0) {
      if (open) hunks.push(open);
      open = null;
      i++;
      j++;
      continue;
    }
    open ??= { aStart: i, aEnd: i, bStart: j, bEnd: j };
    if (e === 1) open.aEnd = ++i;
    else open.bEnd = ++j;
  }
  if (open) hunks.push(open);
  return { hunks, truncated, tooMany: false };
}

export type HunkKind = 'changed' | 'removed' | 'added';

/** What a hunk says, with long runs shortened to `maxWords` words and an ellipsis. */
export function describeHunk(
  oldWords: readonly string[],
  newWords: readonly string[],
  h: Hunk,
  maxWords = 12,
): { kind: HunkKind; before: string; after: string } {
  const clip = (list: readonly string[], s: number, e: number) =>
    list.slice(s, Math.min(e, s + maxWords)).join(' ') + (e - s > maxWords ? ' …' : '');
  const before = clip(oldWords, h.aStart, h.aEnd);
  const after = clip(newWords, h.bStart, h.bEnd);
  const kind: HunkKind = !before ? 'added' : !after ? 'removed' : 'changed';
  return { kind, before, after };
}

/** The smallest box around some words' boxes, or null when none has one. */
export function unionBox(list: ReadonlyArray<Word>, start: number, end: number): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = start; i < end; i++) {
    const b = list[i]?.box;
    if (!b) continue;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
