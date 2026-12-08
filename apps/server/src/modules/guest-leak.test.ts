// SPDX-License-Identifier: AGPL-3.0-only
// The guest-leak suite (M2 exit criterion; skill proof-external-review-security §9).
// For every kind of guest, crawl every GET endpoint in the OpenAPI spec with every id we know
// (theirs, other guests', internal ones), plus realtime, and assert nothing internal leaks:
// no internal thread ids or text, no internal emails, no other guest's email, 404 (never 403)
// for what they can't see, and counts that match what they can see. Then try the mutations a
// guest must never be able to make, and check that "hidden" and "missing" take the same time.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeImage } from '../test/fixtures.js';
import {
  Client,
  codeFrom,
  invite,
  lastMail,
  renders,
  setupOrg,
  sixDigits,
  socket,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../test/helpers.js';

const SENTINEL = 'INTERNAL-SENTINEL';
const INTERNAL_DOMAIN = '@harrow.test';

let srv: TestServer;
let owner: Client;
let ana: { client: Client; me: { id: string } };
let hidden: { client: Client; me: { id: string } };
const ids = new Set<string>();
const internalThreadIds: string[] = [];
const proofs: Record<'a' | 'b' | 'c', { proofId: string; versionId: string }> = {} as never;
let projectId: string;
let folderId: string;
const guests: Record<string, Client> = {};
const guestEmails = {
  g1: 'gia@client-one.test',
  g2: 'gabe@client-two.test',
  v: 'vera@client-one.test',
};

async function newProof(name: string, w: number, folder?: string) {
  const r = await tusUpload(
    ana.client,
    { filename: `${name}.png`, projectId, ...(folder ? { folderId: folder } : {}) },
    await makeImage(w, 200),
  );
  await renders(srv);
  ids.add(r.status!.proofId);
  ids.add(r.status!.versionId);
  return { proofId: r.status!.proofId as string, versionId: r.status!.versionId as string };
}

async function thread(versionId: string, body: string, visibility: 'everyone' | 'internal') {
  const t = (
    await ana.client.post(`/versions/${versionId}/threads`, {
      at: { x: 0.3, y: 0.3 },
      body,
      visibility,
    })
  ).body;
  ids.add(t.id);
  ids.add(t.comments[0].id);
  if (visibility === 'internal') internalThreadIds.push(t.id);
  const reply = (await ana.client.post(`/threads/${t.id}/comments`, { body: `${body} (reply)` }))
    .body;
  ids.add(reply.id);
  return t;
}

beforeAll(async () => {
  srv = await startTestServer(
    // The crawl sends thousands of requests per guest; the general limit isn't under test here.
    { RENDER_CONCURRENCY: '2', RATE_LIMIT_PER_MINUTE: '100000' },
    { SMTP_URL: 'outbox:' },
  );
  owner = await setupOrg(srv);
  ana = await invite(owner, srv, 'ana');
  hidden = await invite(owner, srv, 'hal');
  ids.add(ana.me.id);
  ids.add(hidden.me.id);
  projectId = (await ana.client.post('/projects', { name: 'Leak test' })).body.id;
  ids.add(projectId);
  folderId = (await ana.client.post(`/projects/${projectId}/folders`, { name: 'Client folder' }))
    .body.id;
  ids.add(folderId);
  proofs.a = await newProof('alpha', 300, folderId);
  proofs.b = await newProof('bravo', 310);
  proofs.c = await newProof('charlie', 320);

  for (const [k, p] of Object.entries(proofs)) {
    await thread(p.versionId, `${SENTINEL}-${k}-1 budget`, 'internal');
    await thread(p.versionId, `Everyone can read this on ${k}`, 'everyone');
  }

  // Hal reviews proof A but is hidden from guests and never posts in an everyone thread.
  await ana.client.post(`/proofs/${proofs.a.proofId}/review`, {
    reviewers: [{ userId: hidden.me.id }, { email: guestEmails.g1, name: 'Gia' }],
  });
  await ana.client.patch(`/proofs/${proofs.a.proofId}/participants/user/${hidden.me.id}`, {
    visibleToGuests: false,
  });
  await ana.client.post(`/proofs/${proofs.b.proofId}/review`, {
    reviewers: [{ email: guestEmails.g2, name: 'Gabe' }],
  });

  for (const k of ['g1', 'g2'] as const) {
    const g = new Client(srv);
    await g.post('/guest/redeem', { code: codeFrom((await lastMail(srv, guestEmails[k])).text) });
    guests[k] = g;
    ids.add((await g.get('/guest/me')).body.id);
  }

  // A verified share-link visitor on the folder (covers proof A), and dead links.
  const link = (
    await ana.client.post('/share-links', {
      targetType: 'folder',
      targetId: folderId,
      canComment: true,
    })
  ).body;
  ids.add(link.id);
  const v = new Client(srv);
  await v.post('/share/open', { token: link.url.split('/s/')[1] });
  await v.post('/guest/identify', { name: 'Vera', email: guestEmails.v });
  await v.post('/guest/verify', { code: sixDigits((await lastMail(srv, guestEmails.v)).text) });
  guests.visitor = v;
  guests.anonymous = new Client(srv);
  await guests.anonymous.post('/share/open', { token: link.url.split('/s/')[1] });

  const revoked = (
    await ana.client.post('/share-links', { targetType: 'proof', targetId: proofs.a.proofId })
  ).body;
  const expired = (
    await ana.client.post('/share-links', {
      targetType: 'proof',
      targetId: proofs.a.proofId,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
  ).body;
  guests.revoked = new Client(srv);
  await guests.revoked.post('/share/open', { token: revoked.url.split('/s/')[1] });
  await ana.client.patch(`/share-links/${revoked.id}`, { revoked: true });
  guests.expired = new Client(srv);
  await guests.expired.post('/share/open', { token: expired.url.split('/s/')[1] });
  await srv.ctx.db
    .updateTable('share_links')
    .set({ expires_at: new Date(Date.now() - 1000).toISOString() })
    .where('id', '=', expired.id)
    .execute();
  ids.add('01ZZZZZZZZZZZZZZZZZZZZZZZZ'); // a well-formed id that doesn't exist
}, 120_000);

afterAll(() => srv?.close());

/** What each guest may legitimately see. */
const scope = (): Record<string, { proofs: string[]; ownEmail: string }> => ({
  g1: { proofs: [proofs.a.proofId], ownEmail: guestEmails.g1 },
  g2: { proofs: [proofs.b.proofId], ownEmail: guestEmails.g2 },
  visitor: { proofs: [proofs.a.proofId], ownEmail: guestEmails.v },
  anonymous: { proofs: [proofs.a.proofId], ownEmail: '' },
  revoked: { proofs: [], ownEmail: '' },
  expired: { proofs: [], ownEmail: '' },
});

function assertClean(who: string, url: string, status: number, body: string) {
  const own = scope()[who]!.ownEmail;
  const where = `${who} GET ${url} (${status})`;
  expect(status, where).not.toBe(403);
  expect(body.includes(SENTINEL), `${where} leaks internal text`).toBe(false);
  for (const id of internalThreadIds)
    expect(body.includes(id), `${where} leaks internal thread id`).toBe(false);
  expect(body.includes(INTERNAL_DOMAIN), `${where} leaks an internal email`).toBe(false);
  for (const e of Object.values(guestEmails))
    if (e !== own) expect(body.includes(e), `${where} leaks another guest's email`).toBe(false);
}

describe('guest-leak suite', () => {
  it('crawls every GET endpoint as every kind of guest without leaking', async () => {
    const spec = (await owner.get('/openapi.json')).body;
    const gets = Object.entries(spec.paths as Record<string, Record<string, unknown>>)
      .filter(([, ops]) => ops.get)
      .map(([p]) => p.replace(/^\/api\/v1/, ''));
    expect(gets.length).toBeGreaterThan(30);
    let requests = 0;
    for (const [who, client] of Object.entries(guests)) {
      for (const template of gets) {
        const names = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
        const urls =
          names.length === 0
            ? [template]
            : names.length === 1
              ? [...ids].map((id) => template.replace(`{${names[0]}}`, id))
              : [...ids].flatMap((id) =>
                  ['user', 'guest'].map((t) =>
                    template.replace(/\{type\}/, t).replace(/\{(id|pid)\}/g, id),
                  ),
                );
        for (const url of urls) {
          const r = await client.req('GET', url.replace('{path}', 'x'));
          requests++;
          assertClean(who, url, r.status, r.raw.body);
        }
      }
    }
    // Query-string routes need their parameters to do anything.
    for (const [who, client] of Object.entries(guests)) {
      const r = await client.get(`/share-links?targetType=proof&targetId=${proofs.a.proofId}`);
      expect(r.status).toBe(401);
      assertClean(who, 'share-links', r.status, r.raw.body);
    }
    expect(requests).toBeGreaterThan(1000);
  }, 300_000);

  it('out-of-scope proofs are 404 and in-scope counts are what the guest can see', async () => {
    for (const [who, s] of Object.entries(scope())) {
      for (const [k, p] of Object.entries(proofs)) {
        const r = await guests[who]!.get(`/proofs/${p.proofId}`);
        if (s.proofs.includes(p.proofId)) {
          expect(r.status, `${who} → ${k}`).toBe(200);
          // One internal and one everyone thread each: guests count only the everyone one.
          expect(r.body.openThreadCount, `${who} count on ${k}`).toBe(1);
          const threads = (await guests[who]!.get(`/versions/${p.versionId}/threads`)).body.items;
          expect(threads).toHaveLength(1);
        } else {
          expect([401, 404], `${who} → ${k}`).toContain(r.status);
        }
      }
    }
    // Internal people see both.
    expect((await ana.client.get(`/proofs/${proofs.a.proofId}`)).body.openThreadCount).toBe(2);
  });

  it('participants hidden from guests stay hidden', async () => {
    const review = (await guests.g1!.get(`/proofs/${proofs.a.proofId}/review`)).body;
    expect(review.participants.map((p: any) => p.person.name)).toEqual(['Gia']);
    const people = (await guests.g1!.get(`/proofs/${proofs.a.proofId}/people`)).body.items;
    expect(people.some((p: any) => p.id === hidden.me.id)).toBe(false);
  });

  it('refuses every mutation a guest must never make', async () => {
    const g1 = guests.g1!;
    const a = proofs.a;
    // An internal comment.
    expect(
      (await g1.post(`/versions/${a.versionId}/threads`, { body: 'x', visibility: 'internal' }))
        .status,
    ).toBe(403);
    // Replying to, editing or resolving internal threads: they don't exist for guests.
    expect((await g1.post(`/threads/${internalThreadIds[0]}/comments`, { body: 'x' })).status).toBe(
      404,
    );
    // Mentioning an internal person hidden from guests.
    expect(
      (
        await g1.post(`/versions/${a.versionId}/threads`, {
          body: 'hi @Hal',
          mentions: [{ type: 'user', id: hidden.me.id }],
        })
      ).status,
    ).toBe(400);
    // Deciding without a verified email (anonymous share-link visitor).
    expect(
      (
        await guests.anonymous!.post(`/proofs/${a.proofId}/decisions`, {
          versionId: a.versionId,
          decision: 'approved',
        })
      ).status,
    ).toBe(403);
    // Deciding on another proof.
    expect(
      (
        await g1.post(`/proofs/${proofs.b.proofId}/decisions`, {
          versionId: proofs.b.versionId,
          decision: 'approved',
        })
      ).status,
    ).toBe(404);
    // Using a revoked or expired link.
    for (const dead of [guests.revoked!, guests.expired!]) {
      expect((await dead.get(`/proofs/${a.proofId}`)).status).toBe(401);
      expect((await dead.post(`/versions/${a.versionId}/threads`, { body: 'x' })).status).toBe(401);
    }
    // Internal-only actions.
    expect(
      (await g1.post(`/proofs/${a.proofId}/review`, { reviewers: [{ email: 'x@y.test' }] })).status,
    ).toBe(401);
    expect(
      (await g1.post('/share-links', { targetType: 'proof', targetId: a.proofId })).status,
    ).toBe(401);
    expect((await g1.patch(`/proofs/${a.proofId}`, { name: 'x' })).status).toBe(401);
    expect((await g1.post(`/proofs/${a.proofId}/unlock`, { reason: 'x' })).status).toBe(401);
  });

  it('realtime: guests get only their proofs and never internal events', async () => {
    const ws1 = await socket(srv, guests.g1!);
    const ws2 = await socket(srv, guests.g2!);
    await ws1.waitFor('hello');
    await ws2.waitFor('hello');
    const t = await thread(proofs.a.versionId, `${SENTINEL}-live`, 'internal');
    await ana.client.patch(`/threads/${t.id}`, { status: 'resolved' });
    const pub = await thread(proofs.a.versionId, 'Live and public', 'everyone');
    await ws1.waitFor('comment.created', (d) => d.comment.body === 'Live and public (reply)');
    await srv.ctx.tasks.idle();
    const s1 = JSON.stringify(ws1.events);
    expect(s1).not.toContain(SENTINEL);
    expect(s1).not.toContain(INTERNAL_DOMAIN);
    expect(s1).not.toContain(t.id);
    expect(s1).toContain(pub.id);
    // g2 isn't on proof A at all.
    expect(JSON.stringify(ws2.events)).not.toContain(proofs.a.proofId);
    // Making a public thread internal tells guests it's gone, without its content.
    await ana.client.patch(`/threads/${pub.id}`, { visibility: 'internal' });
    const gone = await ws1.waitFor('thread.deleted', (d) => d.threadId === pub.id);
    expect(gone).toEqual({
      threadId: pub.id,
      proofId: proofs.a.proofId,
      versionId: proofs.a.versionId,
    });
    ws1.close();
    ws2.close();
  });

  it('a hidden proof and a missing one look the same, in time too', async () => {
    // A fresh address: the crawl above used up this guest's per-IP request budget.
    const g = new Client(srv);
    g.cookie = guests.g1!.cookie;
    const sample = async (url: string) => {
      const out: number[] = [];
      for (let i = 0; i < 60; i++) {
        const t0 = performance.now();
        const r = await g.get(url);
        out.push(performance.now() - t0);
        expect(r.status).toBe(404);
        expect(r.body).toEqual({ error: 'not_found', message: 'Proof not found' });
      }
      out.sort((x, y) => x - y);
      return out[Math.floor(out.length * 0.95)]!;
    };
    const hiddenP95 = await sample(`/proofs/${proofs.c.proofId}`);
    const missingP95 = await sample('/proofs/01ZZZZZZZZZZZZZZZZZZZZZZZZ');
    expect(Math.abs(hiddenP95 - missingP95)).toBeLessThan(20);
  });
});
