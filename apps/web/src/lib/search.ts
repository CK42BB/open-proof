// SPDX-License-Identifier: AGPL-3.0-only
// Search (PRD Q-3) and the quick switcher (Q-4): pure helpers for results, and the switcher's
// open state (the Shell's search button and Ctrl/⌘-K both open it).
import { create } from 'zustand';
import type { Project, SearchHit } from '@opensuite/proof-shared';

/** A snippet split into plain and matched parts, from the server's [start, end) ranges. */
export function markSegments(
  snippet: string,
  marks: ReadonlyArray<readonly [number, number]>,
): Array<{ text: string; mark: boolean }> {
  const out: Array<{ text: string; mark: boolean }> = [];
  const sorted = [...marks]
    .map(([a, b]) => [Math.max(0, a), Math.min(snippet.length, b)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let at = 0;
  for (const [a, b] of sorted) {
    if (b <= at) continue; // overlaps a range already marked
    const start = Math.max(a, at);
    if (start > at) out.push({ text: snippet.slice(at, start), mark: false });
    out.push({ text: snippet.slice(start, b), mark: true });
    at = b;
  }
  if (at < snippet.length) out.push({ text: snippet.slice(at), mark: false });
  return out;
}

/**
 * Where a hit opens. Comments select their thread on the version it was made on; PDF text
 * opens that page (the viewer's `page` is 1-based, the hit's is 0-based).
 */
export function hitHref(hit: SearchHit): string {
  const q = new URLSearchParams();
  if (hit.kind !== 'proof' && hit.versionNumber) q.set('v', String(hit.versionNumber));
  if (hit.kind === 'comment' && hit.threadId) q.set('thread', hit.threadId);
  if (hit.kind === 'page' && hit.page !== null) q.set('page', String(hit.page + 1));
  const s = q.toString();
  return `/proofs/${hit.proofId}${s ? `?${s}` : ''}`;
}

/** A stable key for a hit in a list. */
export const hitKey = (hit: SearchHit, i: number) =>
  `${hit.kind}:${hit.proofId}:${hit.threadId ?? ''}:${hit.page ?? ''}:${i}`;

/** Projects whose name contains every word typed (case- and accent-insensitive), best first. */
export function matchProjects(projects: readonly Project[], query: string, limit = 5): Project[] {
  const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return projects
    .map((p) => ({ p, name: fold(p.name) }))
    .filter(({ name }) => words.every((w) => name.includes(w)))
    .sort(
      (a, b) =>
        Number(b.name.startsWith(words[0]!)) - Number(a.name.startsWith(words[0]!)) ||
        Number(a.p.status === 'archived') - Number(b.p.status === 'archived') ||
        a.name.localeCompare(b.name),
    )
    .slice(0, limit)
    .map(({ p }) => p);
}

interface SwitcherState {
  open: boolean;
  show(): void;
  hide(): void;
}

export const useQuickSwitcher = create<SwitcherState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}));

/** "⌘K" on Apple platforms, "Ctrl+K" elsewhere: shown next to the search button. */
export function switcherKeys() {
  const p = typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : '';
  return /Mac|iPhone|iPad/i.test(p) ? '⌘K' : 'Ctrl+K';
}
