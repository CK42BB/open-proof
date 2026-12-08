// SPDX-License-Identifier: AGPL-3.0-only
// Integrations (M5) over the public API: scoped API tokens, bot accounts, outgoing webhooks
// (signature, retries, turning off), OpenAPI scope notes.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { product } from '@opensuite/brand';
import { hmacSha256 } from '../lib/crypto.js';
import { makeImage } from '../test/fixtures.js';
import {
  Client,
  invite,
  renders,
  setupOrg,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../test/helpers.js';
import {
  deliverDue,
  DISABLE_AFTER_FAILED_DELIVERIES,
  RETRY_MINUTES,
} from './integrations/webhooks.js';

let srv: TestServer;
let owner: Client;
let ana: { client: Client; me: { id: string } };
let projectId: string;

/** A client that authenticates with a bearer token only (no cookies, like a script). */
function tokenClient(token: string) {
  const c = new Client(srv);
  const auth = { authorization: `Bearer ${token}` };
  return {
    get: (u: string) => c.req('GET', u, undefined, auth),
    post: (u: string, b: unknown = {}) => c.req('POST', u, b, auth),
    patch: (u: string, b: unknown = {}) => c.req('PATCH', u, b, auth),
    del: (u: string) => c.req('DELETE', u, undefined, auth),
    raw: c,
  };
}

interface Received {
  headers: IncomingMessage['headers'];
  body: string;
}
let receiver: Server;
let received: Received[] = [];
let answer = 200;
let hookUrl: string;

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = answer;
      res.end('ok');
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  srv = await startTestServer({ OUTBOUND_PRIVATE_HOSTS: '127.0.0.1' });
  owner = await setupOrg(srv);
  ana = await invite(owner, srv, 'ana');
  projectId = (await ana.client.post('/projects', { name: 'Integrations' })).body.id;
}, 60_000);

afterAll(async () => {
  await srv?.close();
  await new Promise((r) => receiver?.close(r));
});

describe('personal API tokens', () => {
  it('shows the token once, lists it without the secret, and authenticates with it', async () => {
    const t = await ana.client.post('/tokens', {
      name: 'Read only',
      scopes: ['proofs:read'],
      expiresInDays: 30,
    });
    expect(t.status).toBe(200);
    expect(t.body.token).toMatch(new RegExp(`^${product.code}_`));
    const list = await ana.client.get('/tokens');
    expect(list.body).toHaveLength(1);
    expect(list.body[0].token).toBeUndefined();
    const api = tokenClient(t.body.token);
    expect((await api.get('/projects')).status).toBe(200);
    // Read-only: no project creation, no comments.
    const denied = await api.post('/projects', { name: 'Nope' });
    expect(denied.status).toBe(403);
    expect(denied.body.message).toContain('proofs:write');
  });

  it('scopes split comments, decisions and proofs; tokens never reach account routes', async () => {
    const t = await ana.client.post('/tokens', {
      name: 'Commenter',
      scopes: ['comments:write'],
      expiresInDays: null,
    });
    const api = tokenClient(t.body.token);
    expect((await api.get('/projects')).status).toBe(403); // no proofs:read
    expect((await api.post('/tokens', { name: 'x', scopes: ['proofs:read'] })).status).toBe(403);
    expect((await api.patch('/me', { displayName: 'Hacked' })).status).toBe(403);
    expect((await api.post('/auth/password', { current: 'x', next: 'y' })).status).toBe(403);
  });

  it('members can’t mint admin tokens; admins can', async () => {
    expect((await ana.client.post('/tokens', { name: 'Admin', scopes: ['admin'] })).status).toBe(
      403,
    );
    const t = await owner.post('/tokens', { name: 'Admin', scopes: ['admin'] });
    expect(t.status).toBe(200);
    expect((await tokenClient(t.body.token).get('/admin/users')).status).toBe(200);
  });

  it('a proofs:write token without admin can’t reach admin routes even as the owner', async () => {
    const t = await owner.post('/tokens', { name: 'Uploads', scopes: ['proofs:write'] });
    expect((await tokenClient(t.body.token).get('/admin/users')).status).toBe(403);
  });

  it('revoked and expired tokens stop working', async () => {
    const t = await ana.client.post('/tokens', { name: 'Short', scopes: ['proofs:read'] });
    const api = tokenClient(t.body.token);
    expect((await api.get('/projects')).status).toBe(200);
    expect((await ana.client.del(`/tokens/${t.body.id}`)).status).toBe(204);
    expect((await api.get('/projects')).status).toBe(401);
    const t2 = await ana.client.post('/tokens', { name: 'Expired', scopes: ['proofs:read'] });
    await srv.ctx.db
      .updateTable('api_tokens')
      .set({ expires_at: '2000-01-01T00:00:00.000Z' })
      .where('id', '=', t2.body.id)
      .execute();
    expect((await tokenClient(t2.body.token).get('/projects')).status).toBe(401);
  });

  it('someone else’s token is not found', async () => {
    const t = await owner.post('/tokens', { name: 'Owner’s', scopes: ['proofs:read'] });
    expect((await ana.client.del(`/tokens/${t.body.id}`)).status).toBe(404);
  });

  it('a decisions:read token can read the record but not download originals', async () => {
    const up = await tusUpload(
      ana.client,
      { filename: 'a.png', projectId },
      await makeImage(80, 60),
    );
    await renders(srv);
    const t = await ana.client.post('/tokens', { name: 'Audit', scopes: ['decisions:read'] });
    const api = tokenClient(t.body.token);
    expect((await api.get(`/proofs/${up.status!.proofId}/decisions`)).status).toBe(200);
    expect((await api.get(`/versions/${up.status!.versionId}/source`)).status).toBe(403);
  });

  it('the OpenAPI document names each route’s scope', async () => {
    const spec = (await ana.client.get('/openapi.json')).body;
    expect(spec.paths['/api/v1/threads/{id}/comments'].post['x-token-scope']).toBe(
      'comments:write',
    );
    expect(spec.paths['/api/v1/proofs/{id}/decisions'].post['x-token-scope']).toBe(
      'decisions:write',
    );
    expect(spec.paths['/api/v1/tokens'].post['x-token-scope']).toBe('session');
    expect(spec.paths['/api/v1/projects'].get['x-token-scope']).toBe('proofs:read');
  });
});

describe('bot accounts', () => {
  it('admins create bots, give them tokens without admin scope, and turn them off', async () => {
    expect((await ana.client.post('/bots', { name: 'Render farm' })).status).toBe(403);
    const bot = await owner.post('/bots', {
      name: 'Render farm',
      description: 'Uploads nightly renders',
    });
    expect(bot.status).toBe(200);
    expect(bot.body.user.isBot).toBe(true);
    expect(
      (await owner.post(`/bots/${bot.body.user.id}/tokens`, { name: 'x', scopes: ['admin'] }))
        .status,
    ).toBe(403);
    const t = await owner.post(`/bots/${bot.body.user.id}/tokens`, {
      name: 'CI',
      scopes: ['proofs:write'],
    });
    const api = tokenClient(t.body.token);
    // A bot sees only projects it's a member of.
    expect((await api.get('/projects')).body.items).toHaveLength(0);
    await ana.client.post(`/projects/${projectId}/members`, {
      userId: bot.body.user.id,
      role: 'contributor',
    });
    expect((await api.get('/projects')).body.items.map((p: any) => p.id)).toContain(projectId);
    const up = await tusUpload(
      api.raw,
      { filename: 'farm.png', projectId },
      await makeImage(64, 64),
      2,
      { authorization: `Bearer ${t.body.token}` },
    );
    expect(up.status?.status).toBe('done');
    const proof = (await ana.client.get(`/proofs/${up.status!.proofId}`)).body;
    expect(proof.ownerId ?? proof.owner?.id).toBe(bot.body.user.id);
    await owner.patch(`/bots/${bot.body.user.id}`, { active: false });
    expect((await api.get('/projects')).status).toBe(401);
    const list = await owner.get('/bots');
    expect(list.body[0].tokens).toHaveLength(1);
  });
});

describe('outgoing webhooks', () => {
  let hookId: string;
  let secret: string;

  it('only admins manage webhooks; the secret is shown once', async () => {
    expect(
      (await ana.client.post('/webhooks', { name: 'x', url: hookUrl, events: ['proof.created'] }))
        .status,
    ).toBe(403);
    const r = await owner.post('/webhooks', {
      name: 'Asset system',
      url: hookUrl,
      events: ['proof.created', 'comment.created', 'thread.resolved', 'decision.created'],
      projectId,
    });
    expect(r.status).toBe(200);
    hookId = r.body.id;
    secret = r.body.secret;
    expect(secret).toBeTruthy();
    expect((await owner.get('/webhooks')).body[0].secret).toBeUndefined();
  });

  it('signs a suite envelope that a receiver can verify', async () => {
    received = [];
    const up = await tusUpload(
      ana.client,
      { filename: 'hooked.png', projectId },
      await makeImage(90, 60),
    );
    await srv.ctx.tasks.idle();
    const got = received.find((r) => r.headers['x-suite-event'] === 'proof.created');
    expect(got).toBeTruthy();
    const env = JSON.parse(got!.body);
    expect(env).toMatchObject({ type: 'proof.created', product: product.code });
    expect(env.data.proof.id).toBe(up.status!.proofId);
    expect(env.data.version.sha256).toMatch(/^[0-9a-f]{64}$/);
    const ts = got!.headers[product.timestampHeader.toLowerCase()] as string;
    const sig = got!.headers[product.signatureHeader.toLowerCase()] as string;
    expect(sig).toBe(`v1=${hmacSha256(secret, `${ts}.${got!.body}`)}`);
    expect(Math.abs(Date.now() / 1000 - Number(ts))).toBeLessThan(300);
  });

  it('sends comment.created and thread.resolved, and nothing it didn’t ask for', async () => {
    const up = await tusUpload(
      ana.client,
      { filename: 'c.png', projectId },
      await makeImage(90, 60),
    );
    await renders(srv);
    received = [];
    const t = await ana.client.post(`/versions/${up.status!.versionId}/threads`, {
      body: 'Logo is too small',
      at: { x: 0.5, y: 0.5 },
    });
    expect(t.status).toBe(200);
    await ana.client.patch(`/threads/${t.body.id}`, { status: 'resolved' });
    await srv.ctx.tasks.idle();
    const types = received.map((r) => JSON.parse(r.body).type);
    expect(types).toContain('comment.created');
    expect(types).toContain('thread.resolved');
    expect(types).not.toContain('render.ready');
    const c = JSON.parse(received.find((r) => r.body.includes('comment.created'))!.body);
    expect(c.data.comment.body).toBe('Logo is too small');
    expect(c.data.comment.author.name).toBe('Ana');
  });

  it('retries failures on a schedule, then marks the delivery failed', async () => {
    answer = 500;
    received = [];
    await tusUpload(ana.client, { filename: 'fail.png', projectId }, await makeImage(40, 40));
    await srv.ctx.tasks.idle();
    let list = (await owner.get(`/webhooks/${hookId}/deliveries`)).body;
    const d = list.find((x: any) => x.event === 'proof.created');
    expect(d).toMatchObject({ status: 'pending', attempts: 1, lastStatus: 500 });
    for (let i = 1; i <= RETRY_MINUTES.length; i++) {
      await srv.ctx.db
        .updateTable('webhook_deliveries')
        .set({ next_attempt_at: '2000-01-01T00:00:00.000Z' })
        .where('id', '=', d.id)
        .execute();
      await deliverDue(srv.ctx);
    }
    list = (await owner.get(`/webhooks/${hookId}/deliveries`)).body;
    expect(list.find((x: any) => x.id === d.id)).toMatchObject({
      status: 'failed',
      attempts: RETRY_MINUTES.length + 1,
    });
    answer = 200;
    const retried = await owner.post(`/webhooks/${hookId}/deliveries/${d.id}/retry`);
    expect(retried.body.status).toBe('delivered');
  });

  it('turns a webhook off after many failed deliveries in a row', async () => {
    await srv.ctx.db
      .updateTable('webhooks')
      .set({ consecutive_failures: DISABLE_AFTER_FAILED_DELIVERIES - 1 })
      .where('id', '=', hookId)
      .execute();
    answer = 410;
    await tusUpload(ana.client, { filename: 'gone.png', projectId }, await makeImage(40, 40));
    await srv.ctx.tasks.idle();
    const d = (await owner.get(`/webhooks/${hookId}/deliveries`)).body[0];
    await srv.ctx.db
      .updateTable('webhook_deliveries')
      .set({ attempts: RETRY_MINUTES.length, next_attempt_at: '2000-01-01T00:00:00.000Z' })
      .where('id', '=', d.id)
      .execute();
    await deliverDue(srv.ctx);
    const hook = (await owner.get('/webhooks')).body.find((w: any) => w.id === hookId);
    expect(hook.active).toBe(false);
    expect(hook.disabledReason).toContain('HTTP 410');
    answer = 200;
    received = [];
    await tusUpload(ana.client, { filename: 'quiet.png', projectId }, await makeImage(40, 40));
    await srv.ctx.tasks.idle();
    expect(received).toHaveLength(0);
    // Turning it back on clears the reason.
    const on = await owner.patch(`/webhooks/${hookId}`, { active: true });
    expect(on.body).toMatchObject({ active: true, disabledReason: null });
  });

  it('test sends a signed ping; rotate replaces the secret', async () => {
    received = [];
    const t = await owner.post(`/webhooks/${hookId}/test`);
    expect(t.body).toMatchObject({ ok: true, status: 200 });
    expect(JSON.parse(received[0]!.body).type).toBe('ping');
    const r = await owner.post(`/webhooks/${hookId}/rotate`);
    expect(r.body.secret).toBeTruthy();
    expect(r.body.secret).not.toBe(secret);
  });

  it('refuses private addresses the operator didn’t allow', async () => {
    const r = await owner.post('/webhooks', {
      name: 'Internal',
      url: 'http://10.1.2.3/hook',
      events: ['proof.created'],
    });
    const t = await owner.post(`/webhooks/${r.body.id}/test`);
    expect(t.body.ok).toBe(false);
    expect(t.body.error).toMatch(/Blocked/);
    await owner.del(`/webhooks/${r.body.id}`);
  });
});

describe('Chat slash command', () => {
  const SECRET = 'chat-slash-secret-0123456789';
  const chat = () => new Client(srv);
  function call(payload: Record<string, unknown>, opts: { secret?: string; ts?: number } = {}) {
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    const body = JSON.stringify(payload);
    return chat().req('POST', '/integrations/chat/command', payload, {
      [product.timestampHeader.toLowerCase()]: ts,
      // OpenChat's prefix; the suite's `v1=` works too.
      [product.signatureHeader.toLowerCase()]: `sha256=${hmacSha256(opts.secret ?? SECRET, `${ts}.${body}`)}`,
    });
  }
  const as = (text: string, user = 'chat-u1') => ({
    command: 'proof',
    text,
    user_id: user,
    user_name: 'olive',
    channel_id: 'c1',
    channel_name: 'design',
    thread_root_id: null,
  });

  it('refuses calls until an admin saves the secret, then checks every signature', async () => {
    expect((await call(as('help'))).status).toBe(401);
    expect((await ana.client.put('/integrations/chat', { slashSecret: SECRET })).status).toBe(403);
    expect((await owner.put('/integrations/chat', { slashSecret: SECRET })).status).toBe(204);
    const info = (await owner.get('/integrations/chat')).body;
    expect(info).toMatchObject({ configured: true, linkedPeople: 0 });
    expect(info.commandUrl).toMatch(/\/api\/v1\/integrations\/chat\/command$/);
    expect((await call(as('help'), { secret: 'wrong-secret-0123456789' })).status).toBe(401);
    expect((await call(as('help'), { ts: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
    const help = await call(as('help'));
    expect(help.status).toBe(200);
    expect(help.body).toMatchObject({ response_type: 'ephemeral' });
    expect(help.body.text).toContain('/proof inbox');
  });

  it('asks an unknown chat user to link, once, through a signed link', async () => {
    const r = await call(as('inbox'));
    const code = /#c=([\w.-]+)/.exec(r.body.text)?.[1];
    expect(code).toBeTruthy();
    expect((await owner.get(`/integrations/chat/link?code=${code}`)).body.chatUserName).toBe(
      'olive',
    );
    expect((await owner.post('/integrations/chat/link', { code: code + 'x' })).status).toBe(400);
    expect((await owner.post('/integrations/chat/link', { code })).body.chatUserName).toBe('olive');
    expect((await owner.get('/integrations/chat')).body.linkedPeople).toBe(1);
  });

  it('lists the inbox and answers approve with a confirmation link only', async () => {
    const up = await tusUpload(
      ana.client,
      { filename: 'chat.png', projectId },
      await makeImage(64, 48),
    );
    await renders(srv);
    const proofId = up.status!.proofId;
    const me = (await owner.get('/me')).body;
    const meId = me.id ?? me.me?.id ?? me.user?.id;
    const sent = await ana.client.post(`/proofs/${proofId}/review`, {
      stages: [{ name: 'Sign-off', rule: 'any', reviewers: [{ userId: meId }] }],
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const inbox = await call(as('inbox'));
    expect(inbox.body.text).toContain('chat');
    expect(inbox.body.text).toContain(`/proofs/${proofId}`);
    const before = (await owner.get(`/proofs/${proofId}/decisions`)).body.items.length;
    const ap = await call(as(`approve ${srv.ctx.config.publicUrl}/proofs/${proofId}`));
    expect(ap.body.text).toContain(`/proofs/${proofId}?panel=review&decide=approved`);
    expect((await owner.get(`/proofs/${proofId}/decisions`)).body.items.length).toBe(before);
    const missing = await call(as('approve 01HZZZZZZZZZZZZZZZZZZZZZZZ'));
    expect(missing.body.text).toContain('can’t find');
    // Another chat user is not the linked person.
    expect((await call(as('inbox', 'chat-u2'))).body.text).toContain('connect your chat account');
  });
});
