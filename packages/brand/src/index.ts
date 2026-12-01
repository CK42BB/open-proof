// SPDX-License-Identifier: AGPL-3.0-only
// The brand corpus as typed data, plus identifiers derived from it. Never hard-code a product
// name, env prefix, cookie or header name: import it from here so a rename is one edit to
// brand/brand.json (docs/adr/0011, brand/CLAUDE.brand.md §5).
import { brand, glyphs } from './brand.generated.js';

export { brand, glyphs };
export type { Brand } from './brand.generated.js';

export type ProductKey = keyof typeof brand.products;

/** Identifiers every suite product derives from its `code` and the suite header prefix. */
export function identifiers(key: ProductKey) {
  const p = brand.products[key];
  return {
    name: p.name,
    noun: p.noun,
    code: p.code,
    envPrefix: p.envPrefix,
    cliName: p.cliName,
    port: p.port,
    exportFormat: p.exportFormat,
    sourceUrl: p.sourceUrl,
    image: `${brand.suite.registry}/${p.image}`,
    sessionCookie: `${p.code}_session`,
    oidcCookie: `${p.code}_oidc`,
    guestCookie: `${p.code}_guest`,
    /** Header required on cookie-authenticated unsafe requests. */
    csrfHeader: `${brand.suite.headerPrefix}CSRF`,
    signatureHeader: `${brand.suite.headerPrefix}Signature`,
    timestampHeader: `${brand.suite.headerPrefix}Timestamp`,
    /** Prefix for API tokens, so secret scanners can recognise them. */
    tokenPrefix: `${p.code}_`,
    storagePrefix: `${p.code}.`,
  } as const;
}

/** The product this repository builds. */
export const product = identifiers('proof');
