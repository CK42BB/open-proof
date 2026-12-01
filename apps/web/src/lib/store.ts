// SPDX-License-Identifier: AGPL-3.0-only
// App state. Server state lives in Zustand stores patched by realtime events (no refetch per event).
import { create } from 'zustand';
import type { Me, OrgSettings, ServerInfo } from '@opensuite/proof-shared';
import { api, errorMessage } from './api';

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
}

interface State {
  info: ServerInfo | null;
  me: Me | null;
  settings: OrgSettings | null;
  /** Booting: info and session are being loaded. */
  loading: boolean;
  bootError: string | null;
  toasts: Toast[];
  boot(): Promise<void>;
  refreshMe(): Promise<void>;
  signedIn(me: Me): Promise<void>;
  signOut(): Promise<void>;
}

let toastSeq = 0;

export const useStore = create<State>((set, get) => ({
  info: null,
  me: null,
  settings: null,
  loading: true,
  bootError: null,
  toasts: [],

  async boot() {
    set({ loading: true, bootError: null });
    try {
      const info = await api.get<ServerInfo>('/info');
      set({ info });
      if (!info.setupRequired) await get().refreshMe();
    } catch (err) {
      set({ bootError: errorMessage(err) });
    } finally {
      set({ loading: false });
    }
  },

  async refreshMe() {
    try {
      const r = await api.get<{ me: Me; settings: OrgSettings }>('/me', { quiet401: true });
      set({ me: r.me, settings: r.settings });
    } catch {
      set({ me: null, settings: null });
    }
  },

  async signedIn(me) {
    set({ me });
    const info = await api.get<ServerInfo>('/info');
    set({ info });
    await get().refreshMe();
  },

  async signOut() {
    await api.post('/auth/logout').catch(() => {});
    set({ me: null, settings: null });
  },
}));

export function toast(text: string, kind: Toast['kind'] = 'info') {
  const id = ++toastSeq;
  useStore.setState((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
  setTimeout(
    () => useStore.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
    6000,
  );
}

export const toastError = (err: unknown) => toast(errorMessage(err), 'error');
