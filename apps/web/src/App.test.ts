// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { safeReturnTo } from './App';

describe('safeReturnTo', () => {
  it('keeps same-site paths and rejects everything else', () => {
    expect(safeReturnTo('/admin/people?x=1')).toBe('/admin/people?x=1');
    expect(safeReturnTo(null)).toBe('/');
    expect(safeReturnTo('//evil.test')).toBe('/');
    expect(safeReturnTo('/\\evil.test')).toBe('/');
    expect(safeReturnTo('https://evil.test')).toBe('/');
  });
});
