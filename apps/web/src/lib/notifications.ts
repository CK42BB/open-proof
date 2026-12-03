// SPDX-License-Identifier: AGPL-3.0-only
// In-app notifications (PRD N-1) and the "waiting for your decision" count for My reviews.
// Loaded after sign-in; the `notification` realtime event adds new ones as they arrive.
import { create } from 'zustand';
import type { MyReview, Notification } from '@opensuite/proof-shared';
import { api } from './api';

interface NotificationsState {
  items: Notification[];
  unread: number;
  loaded: boolean;
  /** Proofs waiting for my decision (My reviews), or null before the first load. */
  reviewsWaiting: number | null;
  load(): Promise<void>;
  loadReviewCount(): Promise<void>;
  markRead(ids?: string[]): Promise<void>;
  onEvent(n: Notification): void;
  reset(): void;
}

export const useNotifications = create<NotificationsState>((set, get) => ({
  items: [],
  unread: 0,
  loaded: false,
  reviewsWaiting: null,

  async load() {
    const r = await api.get<{ items: Notification[]; unread: number }>('/notifications');
    set({ items: r.items, unread: r.unread, loaded: true });
  },

  async loadReviewCount() {
    const r = await api.get<{ items: MyReview[] }>('/me/reviews');
    set({ reviewsWaiting: r.items.length });
  },

  async markRead(ids) {
    const targets =
      ids ??
      get()
        .items.filter((n) => !n.read)
        .map((n) => n.id);
    if (!targets.length && ids) return;
    // Optimistic: the badge drops at once; a failed request reloads the truth.
    const hit = new Set(targets);
    set((s) => {
      const newlyRead = s.items.filter((n) => !n.read && (!ids || hit.has(n.id))).length;
      return {
        items: s.items.map((n) => (!ids || hit.has(n.id) ? { ...n, read: true } : n)),
        unread: ids ? Math.max(0, s.unread - newlyRead) : 0,
      };
    });
    try {
      await api.post('/notifications/read', ids ? { ids } : {});
    } catch {
      await get()
        .load()
        .catch(() => {});
    }
  },

  onEvent(n) {
    set((s) => {
      if (s.items.some((x) => x.id === n.id)) return s;
      return { items: [n, ...s.items].slice(0, 100), unread: s.unread + (n.read ? 0 : 1) };
    });
    // A new review request (or a decision elsewhere) can change what's waiting for me.
    if (n.kind === 'review_requested' || n.kind === 'new_version')
      void get()
        .loadReviewCount()
        .catch(() => {});
  },

  reset() {
    set({ items: [], unread: 0, loaded: false, reviewsWaiting: null });
  },
}));

/** Realtime hook: call for every `notification` event. */
export function handleNotificationEvent(n: Notification) {
  useNotifications.getState().onEvent(n);
}
