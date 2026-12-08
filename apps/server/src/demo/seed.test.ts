// SPDX-License-Identifier: AGPL-3.0-only
// The demo seed runs end to end through the public API and leaves a realistic workspace.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, PASSWORD, startTestServer, type TestServer } from '../test/helpers.js';
import { DEMO_EMAIL, seedDemo } from './seed.js';

let srv: TestServer;
beforeAll(async () => {
  srv = await startTestServer({ RENDER_CONCURRENCY: '3' });
}, 60_000);
afterAll(() => srv?.close());

describe('seed-demo', () => {
  it('fills an empty instance with projects, proofs, comments and a carried version', async () => {
    const r = await seedDemo(srv, { password: PASSWORD });
    expect(r.email).toBe(DEMO_EMAIL);
    const c = new Client(srv);
    expect((await c.post('/auth/login', { email: DEMO_EMAIL, password: PASSWORD })).status).toBe(
      200,
    );
    const projects = (await c.get('/projects')).body.items;
    expect(projects.map((p: { name: string }) => p.name)).toHaveLength(3);
    const tidewell = projects.find((p: { name: string }) => p.name.startsWith('Tidewell'));
    const proofs = (await c.get(`/projects/${tidewell.id}/proofs`)).body.items;
    expect(proofs).toHaveLength(5);
    expect(
      proofs.every(
        (p: { currentVersion: { renderStatus: string } }) =>
          p.currentVersion.renderStatus === 'ready',
      ),
    ).toBe(true);
    const poster = proofs.find((p: { name: string }) => p.name === 'Spring launch poster');
    expect(poster).toMatchObject({ versionCount: 2, status: 'in_review' });
    expect(poster.currentVersion.pages[0].tiles).toBeTruthy();
    const threads = (await c.get(`/versions/${poster.currentVersion.id}/threads`)).body.items;
    expect(threads.some((t: { ghost: boolean }) => t.ghost)).toBe(true);
    expect(threads.some((t: { visibility: string }) => t.visibility === 'internal')).toBe(true);
    // M4: two stages, the studio has approved and the client stage is running; labels.
    const review = (await c.get(`/proofs/${poster.id}/review`)).body;
    expect(review.stages.map((s: { name: string; status: string }) => [s.name, s.status])).toEqual([
      ['Studio', 'complete'],
      ['Tidewell', 'active'],
    ]);
    expect(poster.labels.map((l: { name: string }) => l.name)).toEqual(['Print']);
    expect((await c.get('/workflow-templates')).body.items).toHaveLength(1);
  }, 180_000);

  it('refuses to run on an instance that is already set up', async () => {
    await expect(seedDemo(srv, { password: PASSWORD })).rejects.toThrow(/empty instance/);
  });
});
