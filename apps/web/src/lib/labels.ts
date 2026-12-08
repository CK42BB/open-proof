// SPDX-License-Identifier: AGPL-3.0-only
// Org-defined proof labels (PRD O-4), loaded once and kept here; admin changes patch the list.
import { create } from 'zustand';
import type { Label } from '@opensuite/proof-shared';
import { api } from './api';
import { t } from './i18n';

/** Label colors are annotation palette tokens 1–7, each with a name for screen readers. */
export const LABEL_COLORS = [1, 2, 3, 4, 5, 6, 7] as const;
const COLOR_NAMES: Record<number, () => string> = {
  1: () => t('Red'),
  2: () => t('Orange'),
  3: () => t('Yellow'),
  4: () => t('Green'),
  5: () => t('Teal'),
  6: () => t('Blue'),
  7: () => t('Purple'),
};
export const colorName = (c: number) => (COLOR_NAMES[c] ?? COLOR_NAMES[1]!)();

/** Labels by name, case-insensitively (the order lists and pickers show). */
export const sortLabels = (list: readonly Label[]) =>
  [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

interface LabelsState {
  items: Label[] | null;
  load(force?: boolean): Promise<Label[]>;
  upsert(l: Label): void;
  remove(id: string): void;
}

let inflight: Promise<Label[]> | null = null;

export const useLabels = create<LabelsState>((set, get) => ({
  items: null,
  async load(force = false) {
    const have = get().items;
    if (have && !force) return have;
    inflight ??= api
      .get<{ items: Label[] }>('/labels')
      .then((r) => {
        const items = sortLabels(r.items);
        set({ items });
        return items;
      })
      .finally(() => (inflight = null));
    return inflight;
  },
  upsert(l) {
    set((s) => ({
      items: sortLabels([...(s.items ?? []).filter((x) => x.id !== l.id), l]),
    }));
  },
  remove(id) {
    set((s) => ({ items: s.items?.filter((x) => x.id !== id) ?? null }));
  },
}));
