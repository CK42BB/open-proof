// SPDX-License-Identifier: AGPL-3.0-only
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { product } from '@opensuite/brand';
import { totpCode } from './lib/crypto.js';
import {
  Client,
  invite,
  PASSWORD,
  setupOrg,
  startTestServer,
  type TestServer,
} from './test/helpers.js';

let srv: TestServer;
let owner: Client;
let alice: Client;
let aliceId: string;

beforeAll(async () => {
  srv = await startTestServer();
  const info = await new Client(srv).get('/info');
  expect(info.body.setupRequired).toBe(true);
  owner = await setupOrg(srv, { reviewFocus: 'video', sampleProject: false });
  ({
    client: alice,
    me: { id: aliceId },
  } = await invite(owner, srv, 'alice'));
});
afterAll(async () => srv?.close());

describe('health and headers', () => {
  it('answers health and readiness probes', async () => {
    expect((await srv.app.inject({ url: '/healthz' })).statusCode).toBe(200);
    expect((await srv.app.inject({ url: '/readyz' })).json()).toEqual({ ok: true });
  });

  it('sends security headers and no-store on the API', async () => {
    const r = (await new Client(srv).get('/info')).raw;
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['content-security-policy']).not.toContain('https:');
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('serves an OpenAPI document that names every route', async () => {
    const spec = (await new Client(srv).get('/openapi.json')).body;
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe(`${product.name} API`);
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/api/v1/setup', '/api/v1/auth/login', '/api/v1/invites/{id}']),
    );
  });

  it('returns JSON 404s for unknown API routes', async () => {
    const r = await new Client(srv).get('/nope');
    expect(r.status).toBe(404);
    expect(r.body.error).toBe('not_found');
  });
});

describe('first-run setup', () => {
  it('records the setup answers and refuses a second setup', async () => {
    const info = await new Client(srv).get('/info');
    expect(info.body).toMatchObject({ setupRequired: false, orgName: 'Harrow Studio' });
    const me = await owner.get('/me');
    expect(me.body.me.role).toBe('owner');
    expect(me.body.settings).toMatchObject({
      reviewFocus: 'video',
      defaultCanvas: 'dark-gray',
      sampleProjectRequested: false,
    });
    const again = await new Client(srv).post('/setup', {
      orgName: 'x',
      email: 'x@x.test',
      displayName: 'x',
      password: PASSWORD,
    });
    expect(again.status).toBe(409);
  });
});

describe('sign-in and sessions', () => {
  it('signs in by email, case-insensitively, and rejects bad passwords', async () => {
    const c = new Client(srv);
    expect(
      (await c.post('/auth/login', { email: 'alice@harrow.test', password: 'wrong-password!' }))
        .status,
    ).toBe(401);
    expect((await c.get('/me')).status).toBe(401);
    const ok = await c.post('/auth/login', { email: 'ALICE@harrow.test', password: PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.me.id).toBe(aliceId);
    expect([ok.raw.headers['set-cookie']].flat()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(new RegExp(`^${product.sessionCookie}=.*HttpOnly`)),
      ]),
    );
  });

  it('rate-limits sign-in attempts per address', async () => {
    const attacker = new Client(srv);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++)
      statuses.push(
        (
          await attacker.post('/auth/login', {
            email: 'alice@harrow.test',
            password: `guess-${i}-xxxx`,
          })
        ).status,
      );
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    // Someone else on another address is unaffected.
    expect(
      (
        await new Client(srv).post('/auth/login', {
          email: 'alice@harrow.test',
          password: PASSWORD,
        })
      ).status,
    ).toBe(200);
  });

  it('requires the CSRF header on cookie-authenticated writes', async () => {
    const r = await alice.req(
      'PATCH',
      '/me',
      { displayName: 'A' },
      { [product.csrfHeader.toLowerCase()]: '' },
    );
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('csrf');
  });

  it('lists and revokes sessions; logout ends the session', async () => {
    const c = new Client(srv);
    await c.post('/auth/login', { email: 'alice@harrow.test', password: PASSWORD });
    const list = await c.get('/auth/sessions');
    const current = list.body.find((s: any) => s.current);
    expect(current).toBeTruthy();
    await c.post('/auth/logout');
    expect(c.cookie).toBe('');
    const other = await alice.get('/auth/sessions');
    expect(other.body.some((s: any) => s.id === current.id)).toBe(false);
  });

  it('changing the password signs out other sessions', async () => {
    const { client: bob } = await invite(owner, srv, 'bob');
    const bob2 = new Client(srv);
    await bob2.post('/auth/login', { email: 'bob@harrow.test', password: PASSWORD });
    const r = await bob.post('/auth/password', {
      currentPassword: PASSWORD,
      newPassword: 'another-long-password',
    });
    expect(r.status).toBe(204);
    expect((await bob2.get('/me')).status).toBe(401);
    expect((await bob.get('/me')).status).toBe(200);
  });
});

describe('two-factor authentication', () => {
  it('supports TOTP sign-in and single-use recovery codes', async () => {
    const { client: carol } = await invite(owner, srv, 'carol');
    const setup = await carol.post('/auth/totp/setup');
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\//);
    const enable = await carol.post('/auth/totp/enable', {
      secret: setup.body.secret,
      code: totpCode(setup.body.secret),
    });
    expect(enable.body.recoveryCodes).toHaveLength(10);

    const fresh = new Client(srv);
    const login = { email: 'carol@harrow.test', password: PASSWORD };
    expect((await fresh.post('/auth/login', login)).body.error).toBe('totp_required');
    expect((await fresh.post('/auth/login', { ...login, totp: '000000' })).body.error).toBe(
      'totp_invalid',
    );
    expect(
      (await fresh.post('/auth/login', { ...login, totp: totpCode(setup.body.secret) })).status,
    ).toBe(200);

    const code = enable.body.recoveryCodes[0];
    expect((await new Client(srv).post('/auth/login', { ...login, totp: code })).status).toBe(200);
    expect((await new Client(srv).post('/auth/login', { ...login, totp: code })).status).toBe(401);
  });

  it('enforces a required 2FA policy on the server, not just in the UI', async () => {
    const { client: dan } = await invite(owner, srv, 'dan');
    // The owner must set up 2FA too once it is required; do it first so they keep access.
    const s = await owner.post('/auth/totp/setup');
    await owner.post('/auth/totp/enable', { secret: s.body.secret, code: totpCode(s.body.secret) });
    expect((await owner.patch('/admin/settings', { require2fa: true })).status).toBe(200);

    const blocked = await dan.get('/admin/users');
    expect(blocked.status).toBe(403);
    expect((await dan.patch('/me', { displayName: 'Dan' })).status).toBe(200); // exempt
    const blockedWrite = await dan.post('/auth/password', {
      currentPassword: PASSWORD,
      newPassword: 'x'.repeat(12),
    });
    expect(blockedWrite.body.error).toBe('totp_setup_required');

    const setup = await dan.post('/auth/totp/setup');
    await dan.post('/auth/totp/enable', {
      secret: setup.body.secret,
      code: totpCode(setup.body.secret),
    });
    expect(
      (await dan.post('/auth/totp/disable', { code: totpCode(setup.body.secret) })).status,
    ).toBe(403);

    await owner.patch('/admin/settings', { require2fa: false });
  });
});

describe('invites and people', () => {
  it('only admins create invites; codes are shown once and are single-use for an email', async () => {
    expect((await alice.post('/invites', {})).status).toBe(403);
    const inv = await owner.post('/invites', { email: 'erin@harrow.test' });
    expect(inv.body.url).toBe(`http://localhost:8081/invite/${inv.body.code}`);
    const list = await owner.get('/invites');
    const listed = list.body.find((i: any) => i.id === inv.body.id);
    expect(listed.code).toBeUndefined();

    const look = await new Client(srv).get(`/auth/invite/${inv.body.code}`);
    expect(look.body).toMatchObject({ orgName: 'Harrow Studio', email: 'erin@harrow.test' });

    const wrong = await new Client(srv).post('/auth/register', {
      inviteCode: inv.body.code,
      email: 'someone@else.test',
      displayName: 'X',
      password: PASSWORD,
    });
    expect(wrong.status).toBe(400);
    const ok = await new Client(srv).post('/auth/register', {
      inviteCode: inv.body.code,
      email: 'erin@harrow.test',
      displayName: 'Erin',
      password: PASSWORD,
    });
    expect(ok.status).toBe(200);
    const reused = await new Client(srv).post('/auth/register', {
      inviteCode: inv.body.code,
      email: 'erin2@harrow.test',
      displayName: 'Erin',
      password: PASSWORD,
    });
    expect(reused.status).toBe(400);
  });

  it('revoked invites stop working; unknown ones are 404', async () => {
    const inv = await owner.post('/invites', {});
    expect((await owner.del(`/invites/${inv.body.id}`)).status).toBe(204);
    expect((await new Client(srv).get(`/auth/invite/${inv.body.code}`)).status).toBe(404);
    expect((await owner.del(`/invites/${inv.body.id}`)).status).toBe(404);
  });

  it('restricts open invites to the allowed signup domains', async () => {
    await owner.patch('/admin/settings', { allowSignupDomains: ['harrow.test'] });
    const inv = await owner.post('/invites', {});
    const r = await new Client(srv).post('/auth/register', {
      inviteCode: inv.body.code,
      email: 'mallory@elsewhere.test',
      displayName: 'M',
      password: PASSWORD,
    });
    expect(r.status).toBe(400);
    await owner.patch('/admin/settings', { allowSignupDomains: [] });
  });

  it('changes roles within the rules and always keeps an owner', async () => {
    expect((await alice.patch(`/admin/users/${aliceId}`, { role: 'admin' })).status).toBe(403);
    expect((await owner.patch(`/admin/users/${aliceId}`, { role: 'admin' })).body.role).toBe(
      'admin',
    );
    const me = (await owner.get('/me')).body.me;
    // Admin Alice can't demote the owner, and the owner can't demote themselves.
    expect((await alice.patch(`/admin/users/${me.id}`, { role: 'member' })).status).toBe(403);
    expect((await owner.patch(`/admin/users/${me.id}`, { role: 'member' })).status).toBe(403);
    await owner.patch(`/admin/users/${aliceId}`, { role: 'member' });
  });

  it('deactivation signs the person out and blocks sign-in', async () => {
    const { client: finn, me } = await invite(owner, srv, 'finn');
    expect(
      (await owner.patch(`/admin/users/${me.id}`, { deactivated: true })).body.deactivated,
    ).toBe(true);
    expect((await finn.get('/me')).status).toBe(401);
    const login = await new Client(srv).post('/auth/login', {
      email: 'finn@harrow.test',
      password: PASSWORD,
    });
    expect(login.body.error).toBe('deactivated');
    await owner.patch(`/admin/users/${me.id}`, { deactivated: false });
    expect(
      (await new Client(srv).post('/auth/login', { email: 'finn@harrow.test', password: PASSWORD }))
        .status,
    ).toBe(200);
  });
});

describe('settings and audit', () => {
  it('validates settings against server limits and SSO configuration', async () => {
    expect((await owner.patch('/admin/settings', { ssoOnly: true })).status).toBe(400);
    expect((await owner.patch('/admin/settings', { maxUploadMb: 999_999 })).status).toBe(400);
    const ok = await owner.patch('/admin/settings', { name: 'Harrow & Finch', maxUploadMb: 100 });
    expect(ok.body).toMatchObject({ name: 'Harrow & Finch', maxUploadMb: 100 });
    expect((await alice.get('/admin/settings')).status).toBe(403);
  });

  it('records security events in the audit log, newest first, with paging', async () => {
    const page = await owner.get('/admin/audit?limit=5');
    expect(page.body.items).toHaveLength(5);
    expect(page.body.nextCursor).toBeTruthy();
    const next = await owner.get(`/admin/audit?limit=5&cursor=${page.body.nextCursor}`);
    expect(next.body.items[0].id < page.body.items[4].id).toBe(true);
    const failed = await owner.get('/admin/audit?action=auth.login_failed');
    expect(failed.body.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(failed.body)).not.toContain('wrong-password');
    expect((await alice.get('/admin/audit')).status).toBe(403);
  });
});
