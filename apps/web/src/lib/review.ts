// SPDX-License-Identifier: AGPL-3.0-only
// The open proof: its versions, the selected version, and that version's threads.
// Realtime events for this proof patch the store; a reconnect reloads it (gap-fill).
import { create } from 'zustand';
import type {
  Comment,
  DecisionRecord,
  Person,
  Proof,
  ReviewState as Review,
  Thread,
  Version,
} from '@opensuite/proof-shared';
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
  /** The review (stage, participants, the caller's capabilities), from the caller's view. */
  review: Review | null;
  /** People the caller may see on this proof, by `type:id`. */
  people: Record<string, Person>;
  decisions: DecisionRecord[];
  loadReview(): Promise<void>;
  loadPeople(): Promise<void>;
  loadDecisions(): Promise<void>;
  setReview(r: Review): void;
  addDecision(d: DecisionRecord): void;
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
  review: null,
  people: {},
  decisions: [],
  announcement: { text: '', n: 0 },

  async loadReview() {
    const id = get().proofId;
    if (!id) return;
    const review = await api.get<Review>(`/proofs/${id}/review`);
    if (get().proofId === id) set({ review });
  },

  async loadPeople() {
    const id = get().proofId;
    if (!id) return;
    const r = await api.get<{ items: Person[] }>(`/proofs/${id}/people`);
    if (get().proofId === id)
      set({ people: Object.fromEntries(r.items.map((p) => [`${p.type}:${p.id}`, p])) });
  },

  async loadDecisions() {
    const id = get().proofId;
    if (!id) return;
    const r = await api.get<{ items: DecisionRecord[] }>(`/proofs/${id}/decisions`);
    if (get().proofId === id) set({ decisions: r.items });
  },

  setReview(r) {
    if (r.proofId === get().proofId) set({ review: r });
  },

  addDecision(d) {
    set((s) => {
      if (d.proofId !== s.proofId) return s;
      const decisions = [d, ...s.decisions.filter((x) => x.id !== d.id)].map((x) =>
        x.principalType === d.principalType &&
        x.principalId === d.principalId &&
        x.versionId === d.versionId &&
        !x.supersededBy &&
        x.id !== d.id
          ? { ...x, supersededBy: d.id }
          : x,
      );
      return { decisions };
    });
  },

  say(text) {
    set((s) => ({ announcement: { text, n: s.announcement.n + 1 } }));
  },

  async open(proofId, versionNumber) {
    set({ proofId, loading: true, error: null, threads: {}, selected: null });
    try {
      const [proof, versions, review, people] = await Promise.all([
        api.get<Proof>(`/proofs/${proofId}`),
        api.get<{ items: Version[] }>(`/proofs/${proofId}/versions`),
        api.get<Review>(`/proofs/${proofId}/review`),
        api.get<{ items: Person[] }>(`/proofs/${proofId}/people`),
      ]);
      if (get().proofId !== proofId) return;
      set({
        review,
        people: Object.fromEntries(people.items.map((p) => [`${p.type}:${p.id}`, p])),
      });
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
    set({
      proofId: null,
      proof: null,
      versions: [],
      versionId: null,
      threads: {},
      selected: null,
      review: null,
      people: {},
      decisions: [],
    });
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

/** A display name for an author: people on the proof first, then the directory. */
export function personName(
  people: Record<string, Person>,
  users: Record<string, { displayName: string }>,
  type: string,
  id: string | null | undefined,
  fallback: string,
) {
  if (!id) return fallback;
  return (
    people[`${type}:${id}`]?.name ??
    (type === 'user' ? users[id]?.displayName : undefined) ??
    fallback
  );
}
