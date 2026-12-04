// SPDX-License-Identifier: AGPL-3.0-only
// End-to-end OIDC sign-in against a mock identity provider (M0 exit criterion: the owner
// signs in with OIDC). The mock implements discovery and the token endpoint, and checks PKCE.
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { product } from '@opensuite/brand';
import { Client, setupOrg, startTestServer, type TestServer } from '../../test/helpers.js';

interface Pending {
  nonce: string;
  challenge: string;
}

class MockIdp {
  server!: Server;
  issuer = '';
  clientId = 'proof-test';
  pending = new Map<string, Pending>();
  /** Claims for the next sign-in. */
  claims: Record<string, unknown> = {};
  tamper: 'none' | 'aud' | 'nonce' = 'none';

  async start() {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', this.issuer || 'http://x');
      if (url.pathname === '/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify({
            issuer: this.issuer,
            authorization_endpoint: `${this.issuer}/authorize`,
            token_endpoint: `${this.issuer}/token`,
          }),
        );
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const form = new URLSearchParams(body);
          const p = this.pending.get(form.get('code') ?? '');
          const verifier = form.get('code_verifier') ?? '';
          const challenge = createHash('sha256').update(verifier).digest('base64url');
          if (!p || p.challenge !== challenge || form.get('client_id') !== this.clientId) {
            res.statusCode = 400;
            return res.end('{"error":"invalid_grant"}');
          }
          const payload = {
            iss: this.issuer,
            aud: this.tamper === 'aud' ? 'someone-else' : this.clientId,
            exp: Math.floor(Date.now() / 1000) + 300,
            nonce: this.tamper === 'nonce' ? 'forged' : p.nonce,
            ...this.claims,
          };
          const jwt = [
            Buffer.from('{"alg":"none"}').toString('base64url'),
            Buffer.from(JSON.stringify(payload)).toString('base64url'),
            '',
          ].join('.');
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ id_token: jwt, access_token: 'at' }));
        });
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Simulates the user approving at the IdP: returns the callback URL the browser would hit. */
  approve(authorizeUrl: string) {
    const u = new URL(authorizeUrl);
    const code = `code-${this.pending.size + 1}`;
    this.pending.set(code, {
      nonce: u.searchParams.get('nonce')!,
      challenge: u.searchParams.get('code_challenge')!,
    });
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    return `/api/v1/auth/oidc/callback?code=${code}&state=${u.searchParams.get('state')}`;
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}

let idp: MockIdp;
let srv: TestServer;

/** Run the browser side of the flow; returns the final redirect and the signed-in client. */
async function ssoSignIn(returnTo = '/projects') {
  const browser = new Client(srv);
  const start = await browser.get(`/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`);
  expect(start.status).toBe(302);
  const stateCookie = [start.raw.headers['set-cookie']]
    .flat()
    .map((c) => String(c).split(';')[0]!)
    .find((c) => c.startsWith(`${product.oidcCookie}=`))!;
  const cb = await browser.req('GET', idp.approve(String(start.raw.headers.location)), undefined, {
    cookie: stateCookie,
  });
  return { browser, location: String(cb.raw.headers.location) };
}

beforeAll(async () => {
  idp = new MockIdp();
  await idp.start();
  srv = await startTestServer(
    {},
    { OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId, OIDC_ALLOWED_DOMAINS: 'harrow.test' },
  );
  await setupOrg(srv);
});
afterAll(async () => {
  await srv?.close();
  await idp?.stop();
});

describe('OIDC single sign-on', () => {
  it('advertises SSO on the sign-in screen', async () => {
    const info = await new Client(srv).get('/info');
    expect(info.body.oidc).toEqual({ enabled: true, label: 'Sign in with SSO' });
  });

  it('signs the owner in by verified email and links the identity', async () => {
    idp.claims = { sub: 'owner-sub', email: 'Owner@harrow.test', email_verified: true };
    const { browser, location } = await ssoSignIn('/projects');
    expect(location).toBe('/projects');
    const me = await browser.get('/me');
    expect(me.body.me).toMatchObject({ email: 'owner@harrow.test', role: 'owner' });

    // Second sign-in matches on the linked subject, even if the IdP email changes.
    idp.claims = { sub: 'owner-sub', email: 'renamed@harrow.test' };
    const again = await ssoSignIn('/');
    expect((await again.browser.get('/me')).body.me.email).toBe('owner@harrow.test');
  });

  it('creates new members on first sign-in when auto-create is on', async () => {
    idp.claims = {
      sub: 'new-sub',
      email: 'gale@harrow.test',
      given_name: 'Gale',
      family_name: 'Stone',
    };
    const { browser } = await ssoSignIn();
    expect((await browser.get('/me')).body.me).toMatchObject({
      displayName: 'Gale Stone',
      role: 'member',
    });
  });

  it('refuses unverified emails and disallowed domains', async () => {
    idp.claims = { sub: 'u1', email: 'x@harrow.test', email_verified: false };
    expect((await ssoSignIn()).location).toMatch(/^\/login\?error=.*verified/);
    idp.claims = { sub: 'u2', email: 'x@elsewhere.test' };
    expect((await ssoSignIn()).location).toMatch(/^\/login\?error=.*domain/);
  });

  it('rejects tokens for another audience or with a wrong nonce', async () => {
    idp.claims = { sub: 'owner-sub', email: 'owner@harrow.test' };
    for (const tamper of ['aud', 'nonce'] as const) {
      idp.tamper = tamper;
      const { browser, location } = await ssoSignIn();
      expect(location).toMatch(/^\/login\?error=/);
      expect((await browser.get('/me')).status).toBe(401);
    }
    idp.tamper = 'none';
  });

  it('rejects a callback without the matching state cookie, and open redirects', async () => {
    const browser = new Client(srv);
    const start = await browser.get('/auth/oidc/start?returnTo=//evil.test');
    browser.jar.clear(); // the callback arrives without the state cookie
    const cb = await browser.get(idp.approve(String(start.raw.headers.location)));
    expect(String(cb.raw.headers.location)).toMatch(/^\/login\?error=/);

    idp.claims = { sub: 'owner-sub', email: 'owner@harrow.test' };
    const r = await ssoSignIn('//evil.test');
    expect(r.location).toBe('/');
  });
});
