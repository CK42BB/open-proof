// SPDX-License-Identifier: AGPL-3.0-only
// Property-based fuzz tests for the outbound address guard (kept in step with Chat's).
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isPrivateAddress } from './safe-fetch.js';

const RUNS = { numRuns: 2_000 };

const v4 = fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255));
const dotted = ([a, b, c, d]: number[]) => `${a}.${b}.${c}.${d}`;
const hex = ([a, b, c, d]: number[]) =>
  `${((a! << 8) | b!).toString(16)}:${((c! << 8) | d!).toString(16)}`;

describe('fuzz: isPrivateAddress', () => {
  it('IPv6 forms that embed an IPv4 address classify like the IPv4 address', () => {
    fc.assert(
      fc.property(v4, (ip) => {
        const want = isPrivateAddress(dotted(ip));
        expect(isPrivateAddress(`::ffff:${dotted(ip)}`)).toBe(want);
        expect(isPrivateAddress(`::ffff:${hex(ip)}`)).toBe(want);
        expect(isPrivateAddress(`0:0:0:0:0:ffff:${hex(ip)}`)).toBe(want);
        expect(isPrivateAddress(`64:ff9b::${hex(ip)}`)).toBe(want);
        expect(isPrivateAddress(`2002:${hex(ip)}::1`)).toBe(want);
      }),
      RUNS,
    );
  });

  it('every loopback, private and link-local IPv4 address is blocked', () => {
    const priv = fc.oneof(
      v4.map(([, b, c, d]) => [127, b, c, d]),
      v4.map(([, b, c, d]) => [10, b, c, d]),
      v4.map(([, , c, d]) => [192, 168, c, d]),
      v4.map(([, b, c, d]) => [172, 16 + (b % 16), c, d]),
      v4.map(([, , c, d]) => [169, 254, c, d]),
    );
    fc.assert(
      fc.property(priv, (ip) => {
        expect(isPrivateAddress(dotted(ip))).toBe(true);
        expect(isPrivateAddress(`::ffff:${hex(ip)}`)).toBe(true);
      }),
      RUNS,
    );
  });

  it('anything that is not an IP address is blocked, and nothing throws', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (s) => {
        const r = isPrivateAddress(s);
        expect(typeof r).toBe('boolean');
      }),
      RUNS,
    );
    for (const s of ['', 'localhost', '1.2.3', '::ffff:', '1::2::3', 'fe80::1%']) {
      expect(isPrivateAddress(s)).toBe(true);
    }
  });

  it('keeps public addresses reachable', () => {
    for (const s of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isPrivateAddress(s)).toBe(false);
    }
  });
});
