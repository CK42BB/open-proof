// SPDX-License-Identifier: AGPL-3.0-only
// Applies the theme (light / dark / system) and density to <html> as data attributes that the
// generated tokens (packages/brand/tokens.css) key off.
import { DEFAULT_PREFERENCES, type UserPreferences } from '@opensuite/proof-shared';

const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
let current: UserPreferences = { ...DEFAULT_PREFERENCES };

function apply() {
  const dark = current.theme === 'dark' || (current.theme === 'system' && !!media?.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.density = current.density;
}

media?.addEventListener('change', apply);

export function applyPreferences(p: Partial<UserPreferences> | undefined) {
  current = { ...current, ...p };
  apply();
}
