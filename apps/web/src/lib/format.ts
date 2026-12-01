// SPDX-License-Identifier: AGPL-3.0-only
// Dates: relative under 7 days ("2 h ago", "yesterday at 4:10 pm"), absolute otherwise, in the
// viewer's timezone, with the full timestamp available for a tooltip (brand/CLAUDE.brand.md §4).
import { t } from './i18n';

const DAY = 86_400_000;

export function fullTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
}

export function relativeTime(iso: string, now = Date.now()) {
  const d = new Date(iso);
  const diff = now - d.getTime();
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (diff < 0) return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (diff < 60_000) return t('just now');
  if (diff < 3_600_000) return t('{n} min ago', { n: Math.floor(diff / 60_000) });
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  if (d >= startOfToday) return t('{n} h ago', { n: Math.floor(diff / 3_600_000) });
  if (d.getTime() >= startOfToday.getTime() - DAY) return t('yesterday at {time}', { time });
  if (diff < 7 * DAY)
    return t('{day} at {time}', {
      day: d.toLocaleDateString(undefined, { weekday: 'long' }),
      time,
    });
  return d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}
