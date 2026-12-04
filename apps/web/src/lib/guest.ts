// SPDX-License-Identifier: AGPL-3.0-only
// The guest session (external reviewers, ADR 0010): who they are and what they may open.
// Guests never see the app shell; they land straight on the proof they were asked to review.
import { create } from 'zustand';
import type { GuestMe } from '@opensuite/proof-shared';
import { api } from './api';

interface GuestState {
  me: GuestMe | null;
  /** /guest/me has been asked once (so the router knows whether a guest session exists). */
  checked: boolean;
  /** The session ended while open (link revoked or expired, removed from the review). */
  ended: boolean;
  load(): Promise<GuestMe | null>;
  redeem(code: string): Promise<string>;
  openShare(token: string, password?: string): Promise<string[]>;
  identify(name: string, email: string): Promise<void>;
  sendCode(): Promise<void>;
  verify(code: string): Promise<GuestMe>;
  markCoached(): Promise<void>;
  signOut(): Promise<void>;
  end(): void;
}

export const useGuest = create<GuestState>((set, get) => ({
  me: null,
  checked: false,
  ended: false,

  async load() {
    try {
      const me = await api.get<GuestMe>('/guest/me', { quiet401: true });
      set({ me, checked: true, ended: false });
      return me;
    } catch {
      set({ me: null, checked: true });
      return null;
    }
  },

  async redeem(code) {
    const r = await api.post<{ proofId: string }>('/guest/redeem', { code });
    await get().load();
    return r.proofId;
  },

  async openShare(token, password) {
    const r = await api.post<{ proofIds: string[] }>('/share/open', {
      token,
      ...(password ? { password } : {}),
    });
    await get().load();
    return r.proofIds;
  },

  async identify(name, email) {
    await api.post('/guest/identify', { name, email });
  },

  async sendCode() {
    await api.post('/guest/verify/send');
  },

  async verify(code) {
    const me = await api.post<GuestMe>('/guest/verify', { code });
    set({ me });
    return me;
  },

  async markCoached() {
    const me = await api.patch<GuestMe>('/guest/me', { coached: true }).catch(() => null);
    if (me) set({ me });
  },

  async signOut() {
    await api.del('/guest/session').catch(() => {});
    set({ me: null });
  },

  end() {
    if (get().me) set({ me: null, ended: true });
  },
}));
