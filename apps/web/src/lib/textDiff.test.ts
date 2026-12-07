// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  describeHunk,
  diffWords,
  myers,
  unionBox,
  words,
  wordsFromLayer,
  type Hunk,
} from './textDiff';

/** Apply hunks to the old words; the result must equal the new words. */
function patch(a: string[], b: string[], hunks: Hunk[]) {
  const out: string[] = [];
  let i = 0;
  for (const h of hunks) {
    out.push(...a.slice(i, h.aStart), ...b.slice(h.bStart, h.bEnd));
    i = h.aEnd;
  }
  return [...out, ...a.slice(i)];
}

function lcs(a: string[], b: string[]) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] =
        a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}

const edits = (hs: Hunk[]) => hs.reduce((n, h) => n + h.aEnd - h.aStart + h.bEnd - h.bStart, 0);

describe('diffWords', () => {
  it('finds nothing in identical text', () => {
    const a = words('Spring sale starts Monday');
    expect(diffWords(a, a)).toEqual({ hunks: [], truncated: false, tooMany: false });
  });

  it('pairs a replaced word as one hunk', () => {
    const a = words('The Spring sale starts Monday');
    const b = words('The Summer sale starts Monday');
    const d = diffWords(a, b);
    expect(d.hunks).toEqual([{ aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 }]);
    expect(describeHunk(a, b, d.hunks[0]!)).toEqual({
      kind: 'changed',
      before: 'Spring',
      after: 'Summer',
    });
  });

  it('reports pure additions and removals', () => {
    const a = words('Free delivery on orders');
    const b = words('Free next-day delivery on all orders');
    const d = diffWords(a, b);
    expect(d.hunks.map((h) => describeHunk(a, b, h))).toEqual([
      { kind: 'added', before: '', after: 'next-day' },
      { kind: 'added', before: '', after: 'all' },
    ]);
    const back = diffWords(b, a);
    expect(back.hunks.map((h) => describeHunk(b, a, h).kind)).toEqual(['removed', 'removed']);
  });

  it('handles empty sides', () => {
    expect(diffWords([], []).hunks).toEqual([]);
    expect(diffWords([], ['New']).hunks).toEqual([{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
    expect(diffWords(['Gone'], []).hunks).toEqual([{ aStart: 0, aEnd: 1, bStart: 0, bEnd: 0 }]);
  });

  it('handles changes at the very start and end', () => {
    const a = words('Hello brave new world');
    const b = words('Goodbye brave new planet');
    const d = diffWords(a, b);
    expect(d.hunks).toHaveLength(2);
    expect(patch(a, b, d.hunks)).toEqual(b);
  });

  it('copes with repeated words', () => {
    const a = words('a a a b a a');
    const b = words('a a b a a a');
    const d = diffWords(a, b);
    expect(patch(a, b, d.hunks)).toEqual(b);
    expect(edits(d.hunks)).toBe(a.length + b.length - 2 * lcs(a, b));
  });

  it('finds a minimal edit script (checked against a dynamic-programming LCS)', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const vocab = ['red', 'blue', 'green', 'sale', 'now', 'the', 'and'];
    for (let run = 0; run < 200; run++) {
      const a = Array.from({ length: Math.floor(rnd() * 14) }, () => vocab[Math.floor(rnd() * 7)]!);
      const b = Array.from({ length: Math.floor(rnd() * 14) }, () => vocab[Math.floor(rnd() * 7)]!);
      const d = diffWords(a, b);
      expect(patch(a, b, d.hunks)).toEqual(b);
      expect(edits(d.hunks)).toBe(a.length + b.length - 2 * lcs(a, b));
    }
  });

  it('caps the words compared and says so', () => {
    const a = Array.from({ length: 30 }, (_, i) => `w${i}`);
    const b = [...a];
    b[25] = 'changed';
    const d = diffWords(a, b, { maxWords: 20 });
    expect(d.truncated).toBe(true);
    expect(d.hunks).toEqual([]);
  });

  it('gives up past the edit cap instead of spending minutes', () => {
    const a = Array.from({ length: 200 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 200 }, (_, i) => `b${i}`);
    const d = diffWords(a, b, { maxEdits: 50 });
    expect(d).toEqual({ hunks: [], truncated: false, tooMany: true });
    expect(diffWords(a, b, { maxEdits: 400 }).tooMany).toBe(false);
  });

  it('stays fast on a long page with a few changes', () => {
    const a = Array.from({ length: 4900 }, (_, i) => `word${i % 300}`);
    const b = [...a];
    b[10] = 'x';
    b[2500] = 'y';
    b.splice(4000, 0, 'z');
    const started = performance.now();
    const d = diffWords(a, b);
    expect(performance.now() - started).toBeLessThan(500);
    expect(patch(a, b, d.hunks)).toEqual(b);
    expect(d.hunks).toHaveLength(3);
  });
});

describe('myers', () => {
  it('returns null past the limit', () => {
    expect(myers([1, 2, 3], [4, 5, 6], 2)).toBeNull();
    expect(myers([1, 2, 3], [4, 5, 6], 6)).toHaveLength(6);
  });
});

describe('describeHunk', () => {
  it('shortens long runs', () => {
    const a = words('one two three four five six');
    const d = describeHunk(a, [], { aStart: 0, aEnd: 6, bStart: 0, bEnd: 0 }, 3);
    expect(d).toEqual({ kind: 'removed', before: 'one two three …', after: '' });
  });
});

describe('wordsFromLayer', () => {
  // A US Letter page: PDF user space has its origin bottom-left; page units top-left.
  const viewport = [1, 0, 0, -1, 0, 792];

  it('splits items into words with boxes in page units', () => {
    const w = wordsFromLayer({
      w: 612,
      h: 792,
      viewport,
      items: [{ str: 'Spring sale', t: [24, 0, 0, 24, 72, 696], w: 110, h: 24 }],
    });
    expect(w.map((x) => x.text)).toEqual(['Spring', 'sale']);
    const box = w[0]!.box!;
    expect(box.x).toBeCloseTo(72);
    expect(box.w).toBeCloseTo((110 * 6) / 11);
    // Baseline at 696 → 96 from the top; the box reaches up by the font height.
    expect(box.y + box.h).toBeGreaterThan(96);
    expect(box.y).toBeLessThan(96 - 20);
    expect(w[1]!.box!.x).toBeCloseTo(72 + (110 * 7) / 11);
  });

  it('keeps words without geometry when the layer has none', () => {
    const w = wordsFromLayer({
      w: 0,
      h: 0,
      viewport: [],
      items: [{ str: '  Hello   there ', t: [], w: 0, h: 0 }],
    });
    expect(w).toEqual([
      { text: 'Hello', box: null },
      { text: 'there', box: null },
    ]);
    expect(unionBox(w, 0, 2)).toBeNull();
  });

  it('unions word boxes', () => {
    const list = [
      { text: 'a', box: { x: 10, y: 10, w: 5, h: 5 } },
      { text: 'b', box: null },
      { text: 'c', box: { x: 30, y: 8, w: 10, h: 4 } },
    ];
    expect(unionBox(list, 0, 3)).toEqual({ x: 10, y: 8, w: 30, h: 7 });
  });
});
