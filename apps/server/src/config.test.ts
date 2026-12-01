// SPDX-License-Identifier: AGPL-3.0-only
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { product } from '@opensuite/brand';
import { envKey, loadConfig } from './config.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'cfg-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('loadConfig', () => {
  it('reads product variables through the brand prefix and applies defaults', () => {
    const dir = tmp();
    const c = loadConfig({ [envKey('DATA_DIR')]: dir });
    expect(envKey('DATA_DIR')).toBe(`${product.envPrefix}DATA_DIR`);
    expect(c.port).toBe(product.port);
    expect(c.publicUrl).toBe(`http://localhost:${product.port}`);
    expect(c.database).toEqual({ kind: 'sqlite', file: path.join(dir, `${product.code}.db`) });
    expect(c.maxUploadMb).toBe(5120);
    expect(c.sourceUrl).toBe(product.sourceUrl);
    expect(c.contentUrl).toBeNull();
  });

  it('generates and persists a secret once', () => {
    const dir = tmp();
    const a = loadConfig({ [envKey('DATA_DIR')]: dir });
    const b = loadConfig({ [envKey('DATA_DIR')]: dir });
    expect(a.secret).toBe(b.secret);
    expect(a.secretGenerated).toBe(true);
    expect(readFileSync(path.join(dir, 'secret.key'), 'utf8').trim()).toBe(a.secret);
  });

  it('fails fast with the full variable name and an example', () => {
    expect(() =>
      loadConfig({ [envKey('DATA_DIR')]: tmp(), [envKey('PUBLIC_URL')]: 'proof.example.com' }),
    ).toThrow(new RegExp(`${envKey('PUBLIC_URL')}: must be an absolute http\\(s\\) URL`));
    expect(() => loadConfig({ [envKey('DATA_DIR')]: tmp(), NODE_ENV: 'production' })).toThrow(
      `${envKey('PUBLIC_URL')}: required in production`,
    );
    expect(() => loadConfig({ [envKey('DATA_DIR')]: tmp(), [envKey('SECRET')]: 'short' })).toThrow(
      'at least 32 characters',
    );
  });

  it('requires the content origin to differ from the app origin', () => {
    const base = {
      [envKey('DATA_DIR')]: tmp(),
      [envKey('PUBLIC_URL')]: 'https://proof.example.com',
    };
    expect(() =>
      loadConfig({ ...base, [envKey('CONTENT_URL')]: 'https://proof.example.com/x' }),
    ).toThrow('different origin');
    const c = loadConfig({ ...base, [envKey('CONTENT_URL')]: 'https://content.example.com/' });
    expect(c.contentUrl).toBe('https://content.example.com');
    expect(c.secureCookies).toBe(true);
  });

  it('selects Postgres and OIDC from the shared, unprefixed variables', () => {
    const c = loadConfig({
      [envKey('DATA_DIR')]: tmp(),
      DATABASE_URL: 'postgres://u:p@db:5432/proof',
      OIDC_ISSUER: 'https://idp.example.com/',
      OIDC_CLIENT_ID: 'proof',
      OIDC_ALLOWED_DOMAINS: 'Example.com, other.test',
    });
    expect(c.database.kind).toBe('postgres');
    expect(c.oidc).toMatchObject({
      issuer: 'https://idp.example.com',
      allowedDomains: ['example.com', 'other.test'],
      autoCreate: true,
    });
  });
});
