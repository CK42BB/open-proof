#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
//
// Brand lint (runs in CI, error mode). Fails on:
//   1. stale generated tokens (packages/brand) — run `pnpm brand:build`;
//   2. color literals (hex, rgb(), hsl()) in web source outside the generated tokens;
//   3. hard-coded product/suite display names or env prefixes in source (import @opensuite/brand);
//   4. banned words (brand.json → voice.banned) in user-facing strings;
//   5. third-party marks in source outside brand.json → legal.nominativeAllowlistPaths;
//   6. status colors under 3:1 contrast against their theme's --bg.
// A line can opt out of checks 2–5 with a trailing `brand-check-ignore: <reason>` comment.
//
// Usage: node brand/scripts/brand-check.mjs

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, OUT_CSS, OUT_TS, ROOT } from './build-tokens.mjs';

const SOURCE_ROOTS = ['apps', 'packages/shared/src', 'e2e'];
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  'test-results',
  'playwright-report',
]);
const SOURCE_EXT = /\.(ts|tsx|mts|js|mjs|css|html)$/;

// ---------- helpers (exported for tests) ----------

/** Minimal glob → RegExp supporting `**`, `*` and literal text. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Remove /* *\/ and // comments, keeping line count so line numbers stay right. */
export function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
}

/** String literals ('…', "…", `…`) in a source line. Approximate, which is fine for linting. */
export function stringLiterals(line) {
  const out = [];
  const re = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

export const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/;

export function wordRegExp(words) {
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${esc.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu');
}

function luminance(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// ---------- checks ----------

export function runChecks(brand, files, read = (f) => readFileSync(path.join(ROOT, f), 'utf8')) {
  const problems = [];
  const add = (file, line, msg) => problems.push({ file, line, msg });

  const names = [
    brand.suite.name,
    ...Object.values(brand.products).flatMap((p) => [p.name, p.formerName].filter(Boolean)),
  ];
  const prefixes = [
    ...Object.values(brand.products).flatMap((p) =>
      [p.envPrefix, p.legacyEnvPrefix].filter(Boolean),
    ),
  ];
  const nameRe = wordRegExp(names);
  const prefixRe = new RegExp(`\\b(${prefixes.join('|')})[A-Z]`);
  const bannedRe = wordRegExp(brand.voice.banned);
  const marksRe = wordRegExp(brand.legal.thirdPartyMarks_list ?? []);
  const allow = (brand.legal.nominativeAllowlistPaths ?? []).map(globToRegExp);

  for (const file of files) {
    const rel = file.split(path.sep).join('/');
    const isWeb = rel.startsWith('apps/web/');
    const isTest = /\.(test|spec)\.[tj]sx?$/.test(rel) || rel.startsWith('e2e/');
    const isLocale = /\/locales\/[^/]+\.json$/.test(rel);
    const marksAllowed = allow.some((re) => re.test(rel));
    const raw = read(rel);

    if (isLocale) {
      // Every key (English source) and value (translation) is a UI string.
      const dict = JSON.parse(raw);
      for (const [k, v] of Object.entries(dict)) {
        for (const s of [k, v]) {
          const b = bannedRe.exec(s);
          if (b) add(rel, 0, `banned word "${b[2]}" in UI string: ${JSON.stringify(s)}`);
          const n = nameRe.exec(s);
          if (n) add(rel, 0, `hard-coded name "${n[2]}" in UI string; use a {product} placeholder`);
        }
      }
      continue;
    }

    const code = rel.endsWith('.html') ? raw : stripComments(raw);
    const lines = code.split('\n');
    const rawLines = raw.split('\n');
    lines.forEach((line, i) => {
      if (/brand-check-ignore:/.test(rawLines[i] ?? '')) return;
      const n = i + 1;
      if (isWeb && /\.(css|tsx?|html)$/.test(rel) && COLOR_LITERAL.test(line)) {
        add(rel, n, 'color literal; use a token from @opensuite/brand/tokens.css');
      }
      const literals = rel.endsWith('.html') ? [line] : stringLiterals(line);
      for (const s of literals) {
        const nm = nameRe.exec(s);
        if (nm) add(rel, n, `hard-coded name "${nm[2]}"; import it from @opensuite/brand`);
        const pf = prefixRe.exec(s);
        if (pf)
          add(
            rel,
            n,
            `hard-coded env prefix "${pf[1]}"; derive it from brand.products.*.envPrefix`,
          );
        if (!isTest) {
          const b = bannedRe.exec(s);
          if (b) add(rel, n, `banned word "${b[2]}" in a string literal`);
        }
        if (!marksAllowed) {
          const mk = marksRe.exec(s);
          if (mk) add(rel, n, `third-party mark "${mk[2]}" outside the nominative allowlist`);
        }
      }
    });
  }

  // Status colors need 3:1 non-text contrast on each theme's background.
  const light = brand.tokens.color.light;
  const dark = { ...light, ...brand.tokens.color.dark };
  for (const [theme, colors] of [
    ['light', light],
    ['dark', dark],
  ]) {
    for (const [k, v] of Object.entries(colors)) {
      if (!k.startsWith('status-')) continue;
      const c = contrast(v, colors.bg);
      if (c < 3)
        add(
          'brand/brand.json',
          0,
          `${theme} --${k} has ${c.toFixed(2)}:1 contrast on --bg (needs 3:1)`,
        );
    }
  }
  return problems;
}

function main() {
  const problems = [];
  const { css, ts } = build();
  for (const [f, v] of [
    [OUT_CSS, css],
    [OUT_TS, ts],
  ]) {
    if (!existsSync(f) || readFileSync(f, 'utf8') !== v)
      problems.push({
        file: path.relative(ROOT, f),
        line: 0,
        msg: 'stale; run `pnpm brand:build`',
      });
  }
  const brand = JSON.parse(readFileSync(path.join(ROOT, 'brand/brand.json'), 'utf8'));
  const files = SOURCE_ROOTS.flatMap((r) => walk(path.join(ROOT, r)))
    .filter((f) => SOURCE_EXT.test(f) || /\/locales\/[^/]+\.json$/.test(f))
    .filter((f) => !f.endsWith('.generated.ts'))
    .map((f) => path.relative(ROOT, f));
  problems.push(...runChecks(brand, files));

  if (problems.length) {
    for (const p of problems) console.error(`${p.file}${p.line ? `:${p.line}` : ''}  ${p.msg}`);
    console.error(`\nbrand-check: ${problems.length} problem(s). See brand/CLAUDE.brand.md.`);
    process.exit(1);
  }
  console.log(`brand-check: ${files.length} files clean (corpus ${brand.corpusVersion}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
