// SPDX-License-Identifier: AGPL-3.0-only
// The people directory: names for authors, members and pins. Loaded once after sign-in and
// patched by user.* events.
import { create } from 'zustand';
import type { User } from '@opensuite/proof-shared';
import { api } from './api';
import { t } from './i18n';

interface DirectoryState {
  users: Record<string, User>;
  loaded: boolean;
  load(): Promise<void>;
  upsert(u: User): void;
}

export const useDirectory = create<DirectoryState>((set) => ({
  users: {},
  loaded: false,
  async load() {
    const r = await api.get<{ items: User[] }>('/users');
    set({ users: Object.fromEntries(r.items.map((u) => [u.id, u])), loaded: true });
  },
  upsert(u) {
    set((s) => ({ users: { ...s.users, [u.id]: u } }));
  },
}));

export const nameOf = (users: Record<string, User>, id: string | null | undefined) =>
  (id && users[id]?.displayName) || t('Someone');
