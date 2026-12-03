// SPDX-License-Identifier: AGPL-3.0-only
// The open proof: its versions, the selected version, and that version's threads.
// Realtime events for this proof patch the store; a reconnect reloads it (gap-fill).
import { create } from 'zustand';
import type { Comment, Proof, Thread, Version } from '@opensuite/proof-shared';
import { api } from './api';

interface ReviewState {
  proofId: string | null;
  proof: Proof | null;
  versions: Version[];
  versionId: string | null;
  /** Threads on the selected version, by id. */
  threads: Record<string, Thread>;
  loading: boolean;
  error: unknown;
  /** Thread selected in the panel or on the canvas. */
  selected: string | null;
  /** Polite screen-reader announcement; `n` changes so repeats are read again. */
  announcement: { text: string; n: number };
  say(text: string): void;
  open(proofId: string, versionNumber?: number): Promise<void>;
  close(): void;
  reload(): Promise<void>;
  selectVersion(id: string): Promise<void>;
  select(threadId: string | null): void;
  upsertThread(t: Thread): void;
  removeThread(id: string): void;
  upsertComment(c: Comment): void;
  upsertVersion(v: Version): void;
  setProof(p: Proof): void;
}

export const useReview = create<ReviewState>((set, get) => ({
  proofId: null,
  proof: null,
  versions: [],
  versionId: null,
  threads: {},
  loading: false,
  error: null,
  selected: null,
  announcement: { text: '', n: 0 },

  say(text) {
    set((s) => ({ announcement: { text, n: s.announcement.n + 1 } }));
  },

  async open(proofId, versionNumber) {
    set({ proofId, loading: true, error: null, threads: {}, selected: null });
    try {
      const [proof, versions] = await Promise.all([
        api.get<Proof>(`/proofs/${proofId}`),
        api.get<{ items: Version[] }>(`/proofs/${proofId}/versions`),
      ]);
      if (get().proofId !== proofId) return;
      const pick =
        versions.items.find((v) => v.number === versionNumber) ??
        versions.items.find((v) => v.id === proof.currentVersion?.id) ??
        versions.items[0];
      set({ proof, versions: versions.items, versionId: pick?.id ?? null });
      if (pick) await get().selectVersion(pick.id);
    } catch (error) {
      set({ error });
    } finally {
      set({ loading: false });
    }
  },

  close() {
    set({ proofId: null, proof: null, versions: [], versionId: null, threads: {}, selected: null });
  },

  async reload() {
    const { proofId, versions, versionId } = get();
    if (!proofId) return;
    const n = versions.find((v) => v.id === versionId)?.number;
    await get().open(proofId, n);
  },

  async selectVersion(id) {
    set({ versionId: id, threads: {}, selected: null });
    const r = await api.get<{ items: Thread[] }>(`/versions/${id}/threads`);
    if (get().versionId !== id) return;
    set({ threads: Object.fromEntries(r.items.map((t) => [t.id, t])) });
  },

  select(threadId) {
    set({ selected: threadId });
  },

  upsertThread(t) {
    if (t.versionId !== get().versionId) return;
    set((s) => ({ threads: { ...s.threads, [t.id]: t } }));
  },

  removeThread(id) {
    set((s) => {
      if (!s.threads[id]) return s;
      const threads = { ...s.threads };
      delete threads[id];
      return { threads, selected: s.selected === id ? null : s.selected };
    });
  },

  upsertComment(c) {
    set((s) => {
      let changed = false;
      const threads = { ...s.threads };
      for (const t of Object.values(s.threads)) {
        if (t.rootId !== c.threadId) continue;
        const comments = t.comments.some((x) => x.id === c.id)
          ? t.comments.map((x) => (x.id === c.id ? c : x))
          : [...t.comments, c];
        threads[t.id] = { ...t, comments };
        changed = true;
      }
      return changed ? { threads } : s;
    });
  },

  upsertVersion(v) {
    set((s) => {
      if (v.proofId !== s.proofId) return s;
      const versions = s.versions.some((x) => x.id === v.id)
        ? s.versions.map((x) => (x.id === v.id ? v : x))
        : [v, ...s.versions].sort((a, b) => b.number - a.number);
      return { versions };
    });
  },

  setProof(p) {
    if (p.id === get().proofId) set({ proof: p });
  },
}));

/** The selected version. */
export const useVersion = () =>
  useReview((s) => s.versions.find((v) => v.id === s.versionId) ?? null);
