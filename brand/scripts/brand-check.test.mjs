// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  contrast,
  globToRegExp,
  runChecks,
  stringLiterals,
  stripComments,
} from './brand-check.mjs';
import { build, ROOT } from './build-tokens.mjs';

const brand = JSON.parse(readFileSync(path.join(ROOT, 'brand/brand.json'), 'utf8'));
const check = (files) => runChecks(brand, Object.keys(files), (f) => files[f]);

test('globs match the allowlist layout', () => {
  assert.ok(
    globToRegExp('apps/server/src/modules/import/**').test(
      'apps/server/src/modules/import/ziflow.ts',
    ),
  );
  assert.ok(globToRegExp('docs/**').test('docs/a/b.md'));
  assert.ok(!globToRegExp('products/*/docs/migration.md').test('products/a/b/docs/migration.md'));
});

test('comments are stripped but line numbers are kept', () => {
  const src = 'a /* #fff\n#000 */ b // #abc\nconst u = "http://x"';
  const out = stripComments(src);
  assert.equal(out.split('\n').length, 3);
  assert.ok(!out.includes('#fff') && !out.includes('#abc'));
  assert.ok(out.includes('http://x'));
});

test('string literals are extracted', () => {
  assert.deepEqual(stringLiterals(`t('Hello {name}') + "x" + \`y\``), ['Hello {name}', 'x', 'y']);
});

test('flags color literals in web source, not in server source', () => {
  const p = check({
    'apps/web/src/a.css': '.x { color: #ff0000; background: rgba(0,0,0,.1) }',
    'apps/server/src/b.ts': "const c = '#ff0000';",
  });
  assert.equal(p.filter((x) => x.msg.startsWith('color literal')).length, 1);
});

test('flags hard-coded names and env prefixes, honours brand-check-ignore', () => {
  const p = check({
    'apps/server/src/a.ts': [
      `const title = '${brand.products.proof.name} API';`,
      `const v = process.env['${brand.products.proof.envPrefix}SECRET'];`,
      `const ok = '${brand.products.proof.name}'; // brand-check-ignore: test fixture`,
    ].join('\n'),
  });
  assert.equal(p.length, 2);
  assert.match(p[0].msg, /hard-coded name/);
  assert.match(p[1].msg, /env prefix/);
});

test('flags banned words in UI strings and locale files', () => {
  const p = check({
    'apps/web/src/a.tsx': "t('Simply click here')",
    'apps/web/src/locales/de.json': JSON.stringify({ 'Sign in': 'Nahtlos seamless' }),
    'apps/web/src/b.test.ts': "it('is seamless', () => {})",
  });
  assert.equal(p.length, 2);
  assert.ok(p.every((x) => /banned word/.test(x.msg)));
});

test('third-party marks are allowed only on allowlisted paths', () => {
  const p = check({
    'apps/web/src/Home.tsx': "t('Better than Ziflow')",
    'apps/server/src/modules/import/ziflow.ts': "const label = 'Import from Ziflow';",
  });
  assert.equal(p.length, 1);
  assert.equal(p[0].file, 'apps/web/src/Home.tsx');
});

test('status tokens in the corpus meet 3:1 contrast', () => {
  assert.deepEqual(check({}), []);
  assert.ok(contrast('#000000', '#ffffff') > 20);
});

test('token build is deterministic and includes themes and reduced motion', () => {
  const a = build();
  const b = build();
  assert.equal(a.css, b.css);
  assert.match(a.css, /:root\[data-theme='dark'\]/);
  assert.match(a.css, /prefers-reduced-motion/);
  assert.match(a.css, /--viewer-neutral-gray: #808080;/);
  assert.match(a.ts, /as const;/);
});
