// SPDX-License-Identifier: AGPL-3.0-only
// Project and proof details (PRD O-1, O-4): a client and due date on projects; a description,
// due date and a new owner on proofs, where the owner must work in the project.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeImage } from '../test/fixtures.js';
import {
  Client,
  invite,
  setupOrg,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../test/helpers.js';

let srv: TestServer;
let owner: Client;
beforeAll(async () => {
  srv = await startTestServer();
  owner = await setupOrg(srv);
}, 60_000);
afterAll(() => srv?.close());

describe('project and proof details', () => {
  it('keeps a client and due date on a project', async () => {
    const due = '2027-03-01T17:00:00.000Z';
    const p = await owner.post('/projects', {
      name: 'Spring',
      client: 'Tidewell Coffee',
      dueAt: due,
    });
    expect(p.body).toMatchObject({ client: 'Tidewell Coffee', dueAt: due });
    const u = await owner.patch(`/projects/${p.body.id}`, { client: '' });
    expect(u.body.client).toBe('');
  });

  it('hands a proof to someone in the project, never to an outsider', async () => {
    const ana = await invite(owner, srv, 'ana');
    const out = await invite(owner, srv, 'otto');
    const p = (await owner.post('/projects', { name: 'Handover' })).body.id;
    await owner.post(`/projects/${p}/members`, { userId: ana.me.id, role: 'contributor' });
    const up = await tusUpload(owner, { filename: 'a.png', projectId: p }, await makeImage(64, 64));
    const proofId = up.status!.proofId;

    const ok = await owner.patch(`/proofs/${proofId}`, {
      ownerId: ana.me.id,
      description: 'The hero banner',
      dueAt: '2027-03-02T17:00:00.000Z',
    });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ownerId: ana.me.id, description: 'The hero banner' });

    const refused = await owner.patch(`/proofs/${proofId}`, { ownerId: out.me.id });
    expect(refused.status).toBe(400);
    expect((await owner.get(`/proofs/${proofId}`)).body.ownerId).toBe(ana.me.id);
  });

  it('nudges reviewers who haven’t decided, at most once an hour', async () => {
    const p = (await owner.post('/projects', { name: 'Nudge' })).body.id;
    const up = await tusUpload(owner, { filename: 'n.png', projectId: p }, await makeImage(64, 64));
    const proofId = up.status!.proofId;
    expect((await owner.post(`/proofs/${proofId}/review/nudge`)).status).toBe(409);
    await owner.post(`/proofs/${proofId}/review`, {
      reviewers: [{ email: 'nell@client.test', name: 'Nell' }],
    });
    const r = await owner.post(`/proofs/${proofId}/review/nudge`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ reminded: 1 });
    const again = await owner.post(`/proofs/${proofId}/review/nudge`);
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/less than an hour ago/);
  });
});
