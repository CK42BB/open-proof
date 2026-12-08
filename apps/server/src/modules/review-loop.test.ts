// SPDX-License-Identifier: AGPL-3.0-only
// The review loop end to end over the public API (M2): send for review, guest sign-in links,
// share links, decisions with the open-comments guard and the append-only record, stage rules,
// new versions, notifications, My reviews, mentions, locks, Chat posts and guest realtime.
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeImage } from '../test/fixtures.js';
import {
  Client,
  codeFrom,
  invite,
  lastMail,
  outbox,
  renders,
  setupOrg,
  sixDigits,
  socket,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../test/helpers.js';

let srv: TestServer;
let owner: Client;
let ana: { client: Client; me: { id: string } }; // project manager
let ben: { client: Client; me: { id: string } }; // contributor
let rita: { client: Client; me: { id: string } }; // internal reviewer, not in the project
let projectId: string;
let proofId: string;
let v1: string;
let chat: Server;
const chatPosts: Array<{ text: string }> = [];

async function upload(c: Client, meta: Record<string, string>, width = 400) {
  const r = await tusUpload(c, { filename: 'banner.png', ...meta }, await makeImage(width, 300));
  expect(r.status?.status).toBe('done');
  await renders(srv);
  return r.status!;
}

async function guestFromInvite(email: string) {
  const mail = await lastMail(srv, email);
  const g = new Client(srv);
  const r = await g.post('/guest/redeem', { code: codeFrom(mail.text) });
  expect(r.status).toBe(200);
  return g;
}

beforeAll(async () => {
  chat = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      chatPosts.push(JSON.parse(body));
      res.end('{}');
    });
  });
  await new Promise<void>((r) => chat.listen(0, '127.0.0.1', r));
  srv = await startTestServer(
    // The mock Chat listens on 127.0.0.1, a private address the operator must allow.
    { RENDER_CONCURRENCY: '2', OUTBOUND_PRIVATE_HOSTS: '127.0.0.1', WEB_PUSH: 'true' },
    { SMTP_URL: 'outbox:' },
  );
  owner = await setupOrg(srv);
  ana = await invite(owner, srv, 'ana');
  ben = await invite(owner, srv, 'ben');
  rita = await invite(owner, srv, 'rita');
  projectId = (await ana.client.post('/projects', { name: 'Tidewell launch' })).body.id;
  await ana.client.post(`/projects/${projectId}/members`, {
    userId: ben.me.id,
    role: 'contributor',
  });
  const up = await upload(ben.client, { projectId });
  proofId = up.proofId;
  v1 = up.versionId;
  // Org admins connect the project to Chat.
  const port = (chat.address() as { port: number }).port;
  expect(
    (
      await ana.client.patch(`/projects/${projectId}`, {
        chatWebhookUrl: `http://127.0.0.1:${port}/hook`,
      })
    ).status,
  ).toBe(403);
  const p = await owner.patch(`/projects/${projectId}`, {
    chatWebhookUrl: `http://127.0.0.1:${port}/hook`,
  });
  expect(p.body.chatConnected).toBe(true);
}, 90_000);

afterAll(async () => {
  await srv?.close();
  chat?.close();
});

describe('sending for review', () => {
  it('needs a manager or the proof owner, and at least one reviewer', async () => {
    const outsider = await invite(owner, srv, 'otto');
    expect(
      (
        await outsider.client.post(`/proofs/${proofId}/review`, {
          reviewers: [{ userId: rita.me.id }],
        })
      ).status,
    ).toBe(404);
    expect((await ben.client.post(`/proofs/${proofId}/review`, {})).status).toBe(400);
  });

  it('invites a user and a guest; the guest gets an email with a sign-in link', async () => {
    const r = await ben.client.post(`/proofs/${proofId}/review`, {
      reviewers: [{ userId: rita.me.id }, { email: 'cleo@client.test', name: 'Cleo Client' }],
      rule: 'all',
      dueAt: '2030-01-10T17:00:00.000Z',
      message: 'Headline and logo size changed.',
    });
    expect(r.status).toBe(200);
    expect(r.body.links).toEqual([]); // email is configured, so nothing to copy by hand
    expect(r.body.review.status).toBe('in_review');
    expect(r.body.review.stage).toMatchObject({ status: 'active', rule: 'all' });
    expect(r.body.review.participants.map((p: any) => p.person.name).sort()).toEqual([
      'Cleo Client',
      'Rita',
    ]);
    const mail = await lastMail(srv, 'cleo@client.test');
    expect(mail.subject).toMatch(/Ben asked you to review banner/);
    expect(mail.text).toContain('Headline and logo size changed.');
    expect(mail.text).toMatch(new RegExp(`/r/${proofId}#k=`));
    // Chat hears about it.
    await srv.ctx.tasks.idle();
    expect(chatPosts.at(-1)?.text).toMatch(/sent \*\*banner\*\* v1 for review/);
  });

  it('the internal reviewer sees it in My reviews and in notifications', async () => {
    const mine = (await rita.client.get('/me/reviews')).body.items;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      role: 'reviewer',
      overdue: false,
      projectName: 'Tidewell launch',
    });
    const n = (await rita.client.get('/notifications')).body;
    expect(n.unread).toBe(1);
    expect(n.items[0]).toMatchObject({ kind: 'review_requested', proofId });
    // Rita isn't in the project but can open the proof as a reviewer.
    expect((await rita.client.get(`/proofs/${proofId}`)).status).toBe(200);
    expect((await rita.client.get(`/projects/${projectId}`)).status).toBe(404);
  });
});

describe('guests', () => {
  let cleo: Client;
  let internalThread: string;

  beforeAll(async () => {
    internalThread = (
      await ana.client.post(`/versions/${v1}/threads`, {
        at: { x: 0.2, y: 0.2 },
        body: 'INTERNAL-SENTINEL-budget is tight',
        visibility: 'internal',
      })
    ).body.id;
    await ana.client.post(`/versions/${v1}/threads`, {
      at: { x: 0.5, y: 0.5 },
      body: 'Is the logo big enough?',
    });
  });

  it('a sign-in link opens the proof once, and only for that guest', async () => {
    const mail = await lastMail(srv, 'cleo@client.test');
    cleo = new Client(srv);
    const r = await cleo.post('/guest/redeem', { code: codeFrom(mail.text) });
    expect(r.body).toEqual({ proofId });
    const me = (await cleo.get('/guest/me')).body;
    expect(me).toMatchObject({ name: 'Cleo Client', email: 'cleo@client.test', verified: true });
    expect(me.proofIds).toEqual([proofId]);
    // Reloading the page with the same link is fine; another browser can't reuse it.
    expect((await cleo.post('/guest/redeem', { code: codeFrom(mail.text) })).status).toBe(200);
    expect(
      (await new Client(srv).post('/guest/redeem', { code: codeFrom(mail.text) })).status,
    ).toBe(410);
    expect((await new Client(srv).post('/guest/redeem', { code: 'x'.repeat(40) })).status).toBe(
      410,
    );
  });

  it('sees the proof and only everyone-visible threads', async () => {
    expect((await cleo.get(`/proofs/${proofId}`)).body.openThreadCount).toBe(1);
    const threads = (await cleo.get(`/versions/${v1}/threads`)).body.items;
    expect(threads).toHaveLength(1);
    expect(JSON.stringify(threads)).not.toContain('SENTINEL');
    expect((await cleo.get(`/proofs/${proofId}/versions`)).status).toBe(200);
    // Internal content is a 404, not a 403.
    expect((await cleo.patch(`/threads/${internalThread}`, { status: 'resolved' })).status).toBe(
      401,
    );
    expect((await cleo.post(`/threads/${internalThread}/comments`, { body: 'hi' })).status).toBe(
      404,
    );
    // Internal-only routes don't take guest sessions at all.
    expect((await cleo.get('/projects')).status).toBe(401);
    expect((await cleo.get('/users')).status).toBe(401);
    // Originals are off for guests by default.
    expect((await cleo.get(`/versions/${v1}/source`)).status).toBe(404);
  });

  it('comments, replies and edits own comments; never internal', async () => {
    expect(
      (await cleo.post(`/versions/${v1}/threads`, { body: 'x', visibility: 'internal' })).status,
    ).toBe(403);
    const t = await cleo.post(`/versions/${v1}/threads`, {
      at: { x: 0.8, y: 0.1 },
      body: 'Make the cup warmer',
    });
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ authorType: 'guest', visibility: 'everyone' });
    const reply = await ana.client.post(`/threads/${t.body.id}/comments`, { body: 'Will do' });
    expect((await cleo.patch(`/comments/${reply.body.id}`, { body: 'hijack' })).status).toBe(403);
    const own = t.body.comments[0].id;
    expect(
      (await cleo.patch(`/comments/${own}`, { body: 'Make the cup a warmer brown' })).status,
    ).toBe(200);
    // A conversation a guest is in can't be made internal.
    expect(
      (await ana.client.patch(`/threads/${t.body.id}`, { visibility: 'internal' })).status,
    ).toBe(403);
    // People: the guest sees names but no internal emails.
    const people = (await cleo.get(`/proofs/${proofId}/people`)).body.items;
    expect(people.find((p: any) => p.name === 'Ana')).toMatchObject({ email: null });
    expect(people.find((p: any) => p.type === 'guest')).toMatchObject({
      email: 'cleo@client.test',
    });
    // Ana was notified of the reply? No: Ana replied. Cleo gets a reply notification (email digest).
    const rows = await srv.ctx.db
      .selectFrom('notifications')
      .selectAll()
      .where('recipient_type', '=', 'guest')
      .where('kind', '=', 'reply')
      .execute();
    expect(rows).toHaveLength(1);
  });

  it('decides with the open-comments guard; the record holds the version hash', async () => {
    const review = (await cleo.get(`/proofs/${proofId}/review`)).body;
    expect(review.me).toMatchObject({
      participantRole: 'reviewer',
      blocker: null,
      canManage: false,
    });
    const open = review.openThreadCount;
    expect(open).toBe(2);
    const guarded = await cleo.post(`/proofs/${proofId}/decisions`, {
      versionId: v1,
      decision: 'approved',
    });
    expect(guarded.status).toBe(409);
    expect(guarded.body).toMatchObject({ error: 'open_comments', details: { count: 2 } });
    const ok = await cleo.post(`/proofs/${proofId}/decisions`, {
      versionId: v1,
      decision: 'approved',
      note: 'Fine as is',
      confirmOpenComments: 2,
    });
    expect(ok.status).toBe(200);
    const v = (await ana.client.get(`/versions/${v1}`)).body;
    expect(ok.body).toMatchObject({
      versionSha256: v.sha256,
      versionNumber: 1,
      name: 'Cleo Client',
    });
    expect(ok.body.ip).toBeNull(); // guests don't get IPs back
    const record = (await ana.client.get(`/proofs/${proofId}/decisions`)).body.items;
    expect(record[0]).toMatchObject({
      email: 'cleo@client.test',
      openThreadsCount: 2,
      versionSha256: v.sha256,
    });
    expect(record[0].ip).toBeTruthy();
    // Still in review: Rita hasn't decided (rule: everyone).
    expect((await ana.client.get(`/proofs/${proofId}`)).body.status).toBe('in_review');
  });

  it('a second decision supersedes the first, which stays in the record', async () => {
    await cleo.post(`/proofs/${proofId}/decisions`, {
      versionId: v1,
      decision: 'approved_with_changes',
      confirmOpenComments: 2,
    });
    const record = (await ana.client.get(`/proofs/${proofId}/decisions`)).body.items;
    expect(record).toHaveLength(2);
    expect(record[1].supersededBy).toBe(record[0].id);
    expect((await cleo.get(`/proofs/${proofId}/decisions`)).body.items).toHaveLength(2);
    expect((await rita.client.get(`/proofs/${proofId}/decisions`)).body.items).toHaveLength(2);
  });

  it('a removed guest loses access at once', async () => {
    const extra = await ana.client.post(`/proofs/${proofId}/participants`, {
      reviewers: [{ email: 'dee@client.test', name: 'Dee' }],
    });
    expect(extra.status).toBe(200);
    const dee = await guestFromInvite('dee@client.test');
    expect((await dee.get(`/proofs/${proofId}`)).status).toBe(200);
    const deeId = (await dee.get('/guest/me')).body.id;
    expect((await ana.client.del(`/proofs/${proofId}/participants/guest/${deeId}`)).status).toBe(
      204,
    );
    expect((await dee.get(`/proofs/${proofId}`)).status).toBe(404);
  });

  it('when everyone approved, the proof is approved and Chat is told', async () => {
    const r = await rita.client.post(`/proofs/${proofId}/decisions`, {
      versionId: v1,
      decision: 'approved',
      confirmOpenComments: 2,
    });
    expect(r.status).toBe(200);
    const proof = (await ana.client.get(`/proofs/${proofId}`)).body;
    expect(proof.status).toBe('approved_with_changes');
    expect((await rita.client.get('/me/reviews')).body.items).toHaveLength(0);
    await srv.ctx.tasks.idle();
    expect(chatPosts.at(-1)?.text).toMatch(/\*\*banner\*\* v1 is approved/);
    const ben_n = (await ben.client.get('/notifications')).body.items.map((n: any) => n.kind);
    expect(ben_n).toContain('approved');
  });

  it('a new version restarts the review; decisions on old versions are refused', async () => {
    const up = await upload(ben.client, { proofId }, 420);
    const review = (await ana.client.get(`/proofs/${proofId}/review`)).body;
    expect(review.status).toBe('in_review');
    expect(review.participants.every((p: any) => p.decision === null)).toBe(true);
    const stale = await cleo.post(`/proofs/${proofId}/decisions`, {
      versionId: v1,
      decision: 'approved',
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('stale_version');
    const changes = await cleo.post(`/proofs/${proofId}/decisions`, {
      versionId: up.versionId,
      decision: 'changes_required',
      note: 'Cup too dark now',
    });
    expect(changes.status).toBe(200);
    expect((await ana.client.get(`/proofs/${proofId}`)).body.status).toBe('changes_required');
    await srv.ctx.tasks.idle();
    expect(chatPosts.at(-1)?.text).toMatch(/Changes required/);
  });

  it('"Not you?" signs the guest out', async () => {
    const g = await guestFromInvite('dee@client.test').catch(() => null);
    void g;
    const c = new Client(srv);
    expect((await c.del('/guest/session')).status).toBe(204);
    expect((await cleo.del('/guest/session')).status).toBe(204);
    expect((await cleo.get('/guest/me')).status).toBe(401);
  });
});

describe('share links', () => {
  let token: string;
  let linkId: string;

  it('contributors may share for viewing and commenting only', async () => {
    expect(
      (
        await ben.client.post('/share-links', {
          targetType: 'proof',
          targetId: proofId,
          canDecide: true,
        })
      ).status,
    ).toBe(403);
    const r = await ana.client.post('/share-links', {
      targetType: 'proof',
      targetId: proofId,
      canComment: true,
      canDecide: true,
      password: 'tidewell',
      label: 'Client review',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ hasPassword: true, canDecide: true });
    token = r.body.url.split('/s/')[1];
    linkId = r.body.id;
    // Managers can copy the link again later.
    const list = (await ana.client.get(`/share-links?targetType=proof&targetId=${proofId}`)).body
      .items;
    expect(list[0].url).toBe(r.body.url);
  });

  it('password, then identity with an emailed code, then commenting and deciding', async () => {
    // Re-open the review (it ended with "changes required"); the existing reviewers stay.
    expect((await ana.client.post(`/proofs/${proofId}/review`, {})).status).toBe(200);
    const v = new Client(srv);
    expect((await v.post('/share/open', { token })).body.error).toBe('password_required');
    expect((await v.post('/share/open', { token, password: 'nope' })).status).toBe(401);
    expect((await v.post('/share/open', { token, password: 'tidewell' })).body.proofIds).toEqual([
      proofId,
    ]);
    const proof = (await v.get(`/proofs/${proofId}`)).body;
    expect(proof.id).toBe(proofId);
    // Anonymous visitors can look but not comment or decide.
    expect(
      (await v.post(`/versions/${proof.currentVersion.id}/threads`, { body: 'anon' })).status,
    ).toBe(403);
    expect((await v.get(`/proofs/${proofId}/review`)).body.me.blocker).toBe('not_verified');
    expect(
      (await v.post('/guest/identify', { name: 'Finn', email: 'finn@client.test' })).status,
    ).toBe(200);
    expect((await v.post('/guest/verify', { code: '000000' })).status).toBe(400);
    const code = sixDigits((await lastMail(srv, 'finn@client.test')).text);
    const me = (await v.post('/guest/verify', { code })).body;
    expect(me).toMatchObject({ identified: true, verified: true, name: 'Finn' });
    expect(
      (await v.post(`/versions/${proof.currentVersion.id}/threads`, { body: 'From Finn' })).status,
    ).toBe(200);
    const d = await v.post(`/proofs/${proofId}/decisions`, {
      versionId: proof.currentVersion.id,
      decision: 'not_relevant',
    });
    expect(d.status).toBe(200);
    const events = (await ana.client.get(`/share-links/${linkId}/events`)).body.items.map(
      (e: any) => e.action,
    );
    expect(events).toEqual(expect.arrayContaining(['open', 'identify', 'comment', 'decide']));
    // Revoking is immediate.
    await ana.client.patch(`/share-links/${linkId}`, { revoked: true });
    expect((await v.get(`/proofs/${proofId}`)).status).toBe(401);
    expect(
      (await new Client(srv).post('/share/open', { token, password: 'tidewell' })).status,
    ).toBe(404);
  });

  it('folder links cover the proofs inside, and stop when a proof moves out', async () => {
    const folder = (await ana.client.post(`/projects/${projectId}/folders`, { name: 'Socials' }))
      .body;
    await ana.client.patch(`/proofs/${proofId}`, { folderId: folder.id });
    const link = (
      await ana.client.post('/share-links', {
        targetType: 'folder',
        targetId: folder.id,
        canComment: false,
      })
    ).body;
    const v = new Client(srv);
    const opened = await v.post('/share/open', { token: link.url.split('/s/')[1] });
    expect(opened.body.proofIds).toEqual([proofId]);
    expect((await v.get(`/proofs/${proofId}`)).status).toBe(200);
    await ana.client.patch(`/proofs/${proofId}`, { folderId: null });
    expect((await v.get(`/proofs/${proofId}`)).status).toBe(404);
  });
});

describe('without email', () => {
  it('staff get links to copy; those guests can comment but must confirm their email to decide', async () => {
    const quiet = await startTestServer();
    try {
      const o = await setupOrg(quiet);
      const pid = (await o.post('/projects', { name: 'P' })).body.id;
      const up = await tusUpload(
        o,
        { filename: 'a.png', projectId: pid },
        await makeImage(100, 80),
      );
      await quiet.ctx.renders.idle(60_000, { includeDelayed: true });
      const r = await o.post(`/proofs/${up.status!.proofId}/review`, {
        reviewers: [{ email: 'gus@client.test' }],
      });
      expect(r.body.links).toHaveLength(1);
      const g = new Client(quiet);
      await g.post('/guest/redeem', { code: codeFrom(r.body.links[0].url) });
      expect((await g.get('/guest/me')).body).toMatchObject({ identified: true, verified: false });
      expect(
        (await g.post(`/versions/${up.status!.versionId}/threads`, { body: 'Looks good' })).status,
      ).toBe(200);
      const review = (await g.get(`/proofs/${up.status!.proofId}/review`)).body;
      expect(review.me.blocker).toBe('not_verified');
      const d = await g.post(`/proofs/${up.status!.proofId}/decisions`, {
        versionId: up.status!.versionId,
        decision: 'approved',
      });
      expect(d.status).toBe(403);
      expect((await g.post('/guest/verify/send')).status).toBe(503);
    } finally {
      await quiet.close();
    }
  }, 60_000);
});

describe('mentions, follow and quiet email', () => {
  it('mentions notify at once; you can only mention people on the proof', async () => {
    const t = await ben.client.post(`/versions/${v1}/threads`, {
      body: '@Ana can you check this?',
      mentions: [{ type: 'user', id: ana.me.id }],
    });
    expect(t.status).toBe(200);
    const n = (await ana.client.get('/notifications')).body.items;
    expect(n.find((x: any) => x.kind === 'mention')).toMatchObject({ actor: { name: 'Ben' } });
    await srv.ctx.tasks.idle();
    expect(
      outbox(srv).some((m) => m.to === 'ana@harrow.test' && /mentioned you/.test(m.subject)),
    ).toBe(true);
    const otto = (await owner.get('/users')).body.items.find((u: any) => u.displayName === 'Otto');
    expect(
      (
        await ben.client.post(`/versions/${v1}/threads`, {
          body: 'hey',
          mentions: [{ type: 'user', id: otto.id }],
        })
      ).status,
    ).toBe(400);
    // Internal threads can't mention guests.
    const cleo = (await ana.client.get(`/proofs/${proofId}/people`)).body.items.find(
      (p: any) => p.type === 'guest' && p.name === 'Cleo Client',
    );
    expect(
      (
        await ben.client.post(`/versions/${v1}/threads`, {
          body: 'secret',
          visibility: 'internal',
          mentions: [{ type: 'guest', id: cleo.id }],
        })
      ).status,
    ).toBe(400);
  });

  it('read and follow', async () => {
    expect((await ana.client.post('/notifications/read', {})).status).toBe(204);
    expect((await ana.client.get('/notifications')).body.unread).toBe(0);
    expect(
      (await ben.client.req('PUT', `/proofs/${proofId}/follow`, { following: false })).body,
    ).toEqual({
      following: false,
    });
  });

  it('push subscriptions are per browser', async () => {
    const sub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'k', auth: 'a' } };
    expect((await ana.client.post('/push/subscribe', sub)).status).toBe(204);
    expect((await ana.client.post('/push/unsubscribe', { endpoint: sub.endpoint })).status).toBe(
      204,
    );
    expect(
      (await ana.client.post('/push/subscribe', { ...sub, endpoint: 'http://x.test' })).status,
    ).toBe(400);
  });
});

describe('outbound safety', () => {
  it('Chat posts to private addresses only for hosts the operator allowed', async () => {
    const { safePostJson } = await import('../lib/safe-fetch.js');
    const port = (chat.address() as { port: number }).port;
    await expect(safePostJson(`http://127.0.0.1:${port}/hook`, { text: 'x' })).rejects.toThrow(
      /Blocked/,
    );
    await expect(safePostJson('http://169.254.169.254/latest', {})).rejects.toThrow(/Blocked/);
    await expect(safePostJson('file:///etc/passwd', {})).rejects.toThrow(/protocol/);
    expect(
      await safePostJson(
        `http://127.0.0.1:${port}/hook`,
        { text: 'ok' },
        { allowPrivateHosts: ['127.0.0.1'] },
      ),
    ).toBe(200);
  });

  it('Web Push is off unless the operator turns it on', async () => {
    const off = await startTestServer();
    try {
      const o = await setupOrg(off);
      expect((await o.get('/info')).body.vapidPublicKey).toBeNull();
      const sub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'k', auth: 'a' } };
      expect((await o.post('/push/subscribe', sub)).status).toBe(409);
    } finally {
      await off.close();
    }
  });
});

describe('locks', () => {
  it('a locked proof refuses comments, versions and decisions until a manager unlocks it', async () => {
    await srv.ctx.db
      .updateTable('proofs')
      .set({ locked_at: new Date().toISOString() })
      .where('id', '=', proofId)
      .execute();
    const proof = (await ana.client.get(`/proofs/${proofId}`)).body;
    expect(proof.lockedAt).toBeTruthy();
    expect(
      (await ana.client.post(`/versions/${proof.currentVersion.id}/threads`, { body: 'x' })).status,
    ).toBe(403);
    const up = await tusUpload(ben.client, { filename: 'b.png', proofId }, await makeImage(10, 10));
    expect(up.created.status).toBe(423);
    expect((await ben.client.post(`/proofs/${proofId}/unlock`, { reason: 'x' })).status).toBe(403);
    const r = await ana.client.post(`/proofs/${proofId}/unlock`, {
      reason: 'Client sent one more change',
    });
    expect(r.status).toBe(200);
    expect(r.body.lockedAt).toBeNull();
  });
});

describe('guest realtime', () => {
  it('guests hear everyone-visible events on their proofs, never internal ones', async () => {
    await ana.client.post(`/proofs/${proofId}/participants`, {
      reviewers: [{ email: 'cleo@client.test' }],
    });
    // Re-inviting an existing participant sends no mail; ask for a fresh link by adding anew.
    const cleo = await guestFromInvite('cleo@client.test').catch(async () => {
      await ana.client.del(
        `/proofs/${proofId}/participants/guest/${(await srv.ctx.db.selectFrom('guests').select('id').where('email', '=', 'cleo@client.test').executeTakeFirstOrThrow()).id}`,
      );
      await ana.client.post(`/proofs/${proofId}/participants`, {
        reviewers: [{ email: 'cleo@client.test' }],
      });
      return guestFromInvite('cleo@client.test');
    });
    const ws = await socket(srv, cleo);
    const hello = await ws.waitFor('hello');
    expect(hello.principal).toBe('guest');
    const vid = (await ana.client.get(`/proofs/${proofId}`)).body.currentVersion.id;
    await ana.client.post(`/versions/${vid}/threads`, {
      body: 'INTERNAL-SENTINEL-2',
      visibility: 'internal',
    });
    await ana.client.post(`/versions/${vid}/threads`, { body: 'Visible to the client' });
    await ws.waitFor(
      'thread.created',
      (d) => d.thread.comments[0].body === 'Visible to the client',
    );
    await srv.ctx.tasks.idle();
    expect(JSON.stringify(ws.events)).not.toContain('SENTINEL');
    expect(ws.of('notification')).toHaveLength(0);
    ws.close();
  });
});

describe('decisions are append-only', () => {
  it('only supersede() and the IP retention rule update the decisions table', () => {
    const root = path.resolve(__dirname, '..');
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) {
          const src = readFileSync(p, 'utf8');
          const parts = src.split("updateTable('decisions')");
          if (parts.length > 1) hits.push(`${path.relative(root, p)}:${parts.length - 1}`);
          // Each update may set exactly one permitted column.
          for (const after of parts.slice(1)) {
            const set = /\.set\(\{([^}]*)\}\)/.exec(after)?.[1]?.trim() ?? '';
            expect(['superseded_by: newId', 'ip: t']).toContain(set);
          }
          if (/deleteFrom\('decisions'\)/.test(src)) hits.push(`${p}: delete`);
        }
      }
    };
    walk(root);
    // The importer chains imported history (an earlier decision superseded by a later one).
    expect(hits.sort()).toEqual(['modules/import/engine.ts:1', 'modules/workflow/service.ts:2']);
  });
});
