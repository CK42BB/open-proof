// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { brand, identifiers, product } from './index.js';

describe('brand identifiers', () => {
  it('derives every identifier from the corpus', () => {
    const p = brand.products.proof;
    expect(product.sessionCookie).toBe(`${p.code}_session`);
    expect(product.csrfHeader).toBe(`${brand.suite.headerPrefix}CSRF`);
    expect(product.image).toBe(`${brand.suite.registry}/${p.image}`);
    expect(product.envPrefix).toMatch(/^[A-Z]+_$/);
  });

  it('gives each product distinct cookies and prefixes', () => {
    const chat = identifiers('chat');
    expect(chat.sessionCookie).not.toBe(product.sessionCookie);
    expect(chat.envPrefix).not.toBe(product.envPrefix);
    expect(chat.csrfHeader).toBe(product.csrfHeader);
  });
});
