// SPDX-License-Identifier: AGPL-3.0-only
// The setup wizard's sample project (PRD B-2): three banner versions, a four-page PDF and a clip,
// with the sample client's comments and decision, made through the public API in the background.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, PASSWORD, startTestServer, type TestServer } from '../test/helpers.js';
import { SAMPLE_GUEST, SAMPLE_PROJECT_NAME } from './sample.js';

let srv: TestServer;
beforeAll(async () => {
  srv = await startTestServer({ RENDER_CONCURRENCY: '3' });
}, 60_000);
afterAll(() => srv?.close());

describe('sample project', () => {
  it('is made after setup when asked for, and leaves no sessions behind', async () => {
    const c = new Client(srv);
    const setup = await c.post('/setup', {
      orgName: 'Fernway Studio',
      email: 'owner@fernway.test',
      displayName: 'Ola Owner',
      password: PASSWORD,
      sampleProject: true,
    });
    expect(setup.status).toBe(200);
    await srv.ctx.tasks.idle();

    const projects = (await c.get('/projects')).body.items;
    expect(projects.map((p: { name: string }) => p.name)).toEqual([SAMPLE_PROJECT_NAME]);
    const proofs = (await c.get(`/projects/${projects[0].id}/proofs`)).body.items;
    const by = (n: string) => proofs.find((p: { name: string }) => p.name.startsWith(n));
    const banner = by('Sourdough Saturdays banner');
    expect(banner).toMatchObject({ versionCount: 3 });
    expect(by('Bakery brochure').currentVersion.pages).toHaveLength(4);
    const clip = by('Bakery teaser').currentVersion;
    expect(clip.media).toMatchObject({ frameCount: 480, fpsNum: 24 });

    expect(srv.ctx.settings.get().sampleProofId).toBe(banner.id);
    const review = (await c.get(`/proofs/${banner.id}/review`)).body;
    expect(JSON.stringify(review)).toContain('approved_with_changes');
    const clipThreads = (await c.get(`/versions/${clip.id}/threads`)).body.items;
    expect(clipThreads.map((t: { frames: unknown }) => t.frames)).toEqual(
      expect.arrayContaining([
        { start: 120, end: 120 },
        { start: 360, end: 470 },
      ]),
    );
    const guest = await srv.ctx.db
      .selectFrom('guests')
      .select('id')
      .where('email', '=', SAMPLE_GUEST.email)
      .executeTakeFirst();
    expect(guest).toBeTruthy();
    // The first-review checklist ignores what the sample did as the owner.
    expect((await c.get('/me/first-review')).body).toEqual({
      uploaded: false,
      invited: false,
      commented: false,
      decided: false,
      sampleProofId: banner.id,
    });
    await c.post(`/versions/${banner.currentVersion.id}/threads`, { body: 'Trying this out.' });
    expect((await c.get('/me/first-review')).body).toMatchObject({ commented: true });
    // Only the owner's real sign-in session remains; the sample's own sessions are gone.
    expect((await srv.ctx.db.selectFrom('sessions').select('id').execute()).length).toBe(1);
    expect((await srv.ctx.db.selectFrom('guest_sessions').select('id').execute()).length).toBe(0);
  }, 180_000);
});
