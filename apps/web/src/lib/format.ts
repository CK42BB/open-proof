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

export function formatBytes(n: number) {
  if (n < 1024) return t('{n} B', { n });
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

/** PDF points to millimetres and inches, for the info panel. */
export const ptToMm = (pt: number) => Math.round((pt / 72) * 25.4);
export const ptToIn = (pt: number) => Math.round((pt / 72) * 100) / 100;

/** A due date for an `<input type="date">`, in the viewer's timezone ('' when unset). */
export function toDateInput(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A date from `<input type="date">` as a due time: 5 pm that day, in the viewer's timezone. */
export function fromDateInput(value: string) {
  return value ? new Date(`${value}T17:00`).toISOString() : null;
}

/** "Due tomorrow at 5 pm" style label for a due date, flagging when it has passed. */
export function dueLabel(iso: string, now = Date.now()) {
  return Date.parse(iso) < now
    ? t('Overdue since {when}', { when: fullTime(iso) })
    : t('Due {when}', { when: fullTime(iso) });
}
