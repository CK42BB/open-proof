// SPDX-License-Identifier: AGPL-3.0-only
// Administration overview and guests (PRD C-1).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeImage } from '../../test/fixtures.js';
import {
  Client,
  invite,
  renders,
  setupOrg,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../../test/helpers.js';

let srv: TestServer;
let owner: Client;
beforeAll(async () => {
  srv = await startTestServer();
  owner = await setupOrg(srv);
}, 60_000);
afterAll(() => srv?.close());

describe('admin overview', () => {
  it('counts storage, previews, reviews and guests, for admins only', async () => {
    const p = (await owner.post('/projects', { name: 'O' })).body.id;
    const up = await tusUpload(owner, { filename: 'a.png', projectId: p }, await makeImage(64, 64));
    await renders(srv);
    await owner.post(`/proofs/${up.status!.proofId}/review`, {
      reviewers: [{ email: 'cleo@client.test', name: 'Cleo Client' }],
    });

    const o = (await owner.get('/admin/overview')).body;
    expect(o.counts).toMatchObject({ people: 1, guests: 1, projects: 1, proofs: 1, versions: 1 });
    expect(o.counts.activeReviews).toBe(1);
    expect(o.storage.kind).toBe('local');
    expect(o.storage.originalBytes).toBeGreaterThan(0);
    expect(o.storage.renditionBytes).toBeGreaterThan(0);
    expect(o.storage.freeBytes).toBeGreaterThan(0);
    expect(o.renders).toMatchObject({ queued: 0, running: 0, failed24h: 0 });
    expect(o.renders.done24h).toBeGreaterThan(0);

    const g = (await owner.get('/admin/guests')).body.items;
    expect(g).toEqual([
      expect.objectContaining({ name: 'Cleo Client', email: 'cleo@client.test', proofCount: 1 }),
    ]);

    const member = await invite(owner, srv, 'mo');
    expect((await member.client.get('/admin/overview')).status).toBe(403);
    expect((await member.client.get('/admin/guests')).status).toBe(403);
  });
});
