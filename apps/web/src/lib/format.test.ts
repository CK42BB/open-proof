// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { relativeTime } from './format';

describe('relativeTime', () => {
  const now = new Date('2026-12-01T15:00:00').getTime();
  const at = (s: string) => new Date(s).toISOString();
  it('uses relative wording under a week', () => {
    expect(relativeTime(at('2026-12-01T14:59:40'), now)).toBe('just now');
    expect(relativeTime(at('2026-12-01T14:45:00'), now)).toBe('15 min ago');
    expect(relativeTime(at('2026-12-01T12:00:00'), now)).toBe('3 h ago');
    expect(relativeTime(at('2026-11-30T16:10:00'), now)).toMatch(/^yesterday at /);
    expect(relativeTime(at('2026-11-27T09:00:00'), now)).toMatch(/ at /);
  });
  it('switches to an absolute date after 7 days', () => {
    expect(relativeTime(at('2026-11-01T09:00:00'), now)).not.toMatch(/ago|at/);
  });
});
