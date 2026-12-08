// SPDX-License-Identifier: AGPL-3.0-only
// Workflow template helpers for the admin list and the project's default template picker.
import type { WorkflowTemplate } from '@opensuite/proof-shared';
import { t } from './i18n';

/** "Internal → Client": the stage names in order. */
export function stageSummary(stages: ReadonlyArray<{ name: string }>): string {
  const names = stages.map((s) => s.name.trim()).filter(Boolean);
  return names.length ? names.join(' → ') : t('No stages');
}

/** Templates a project may use as its default: the org's and that project's own. */
export function templatesForProject(
  all: readonly WorkflowTemplate[],
  projectId: string,
): WorkflowTemplate[] {
  return all
    .filter((x) => x.scope === 'org' || x.projectId === projectId)
    .sort(
      (a, b) =>
        Number(a.scope === 'project') - Number(b.scope === 'project') ||
        a.name.localeCompare(b.name),
    );
}

/**
 * "24, 4" → [24, 4] (largest first, no repeats; 0 means none). Null when an entry isn't a whole
 * number of hours up to 8,760.
 */
export function parseHoursList(text: string): number[] | null {
  const parts = text
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n > 24 * 365) return null;
    if (n === 0) continue;
    if (!out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => b - a);
}

/** A whole number in [min, max], or null. */
export function parseWhole(text: string, min: number, max: number): number | null {
  if (!/^\s*\d+\s*$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}
