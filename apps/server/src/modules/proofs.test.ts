// SPDX-License-Identifier: AGPL-3.0-only
// Proof core end to end over the public API: projects, resumable uploads, rendering,
// renditions, permissions, threads, realtime and carry-forward (M1 exit criteria).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeImage, makePdf, SAMPLE_SVG } from '../test/fixtures.js';
import {
  Client,
  invite,
  renders,
  setupOrg,
  socket,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../test/helpers.js';

let srv: TestServer;
let owner: Client;
let ana: { client: Client; me: { id: string } };
let ben: { client: Client; me: { id: string } };
let vic: { client: Client; me: { id: string } };
let outsider: { client: Client; me: { id: string } };
let projectId: string;

beforeAll(async () => {
  srv = await startTestServer({ RENDER_CONCURRENCY: '2' });
  owner = await setupOrg(srv);
  ana = await invite(owner, srv, 'ana');
  ben = await invite(owner, srv, 'ben');
  vic = await invite(owner, srv, 'vic');
  outsider = await invite(owner, srv, 'otto');
  const p = await ana.client.post('/projects', { name: 'Spring campaign', description: 'Banners' });
  expect(p.status).toBe(200);
  expect(p.body).toMatchObject({ myRole: 'manager', memberCount: 1 });
  projectId = p.body.id;
  expect(
    (
      await ana.client.post(`/projects/${projectId}/members`, {
        userId: ben.me.id,
        role: 'contributor',
      })
    ).status,
  ).toBe(200);
  expect(
    (await ana.client.post(`/projects/${projectId}/members`, { userId: vic.me.id, role: 'viewer' }))
      .status,
  ).toBe(200);
}, 60_000);

afterAll(() => srv?.close());

describe('projects and folders', () => {
  it('lists projects by membership; admins see all', async () => {
    expect((await ana.client.get('/projects')).body.items).toHaveLength(1);
    expect((await outsider.client.get('/projects')).body.items).toHaveLength(0);
    const all = (await owner.get('/projects')).body.items;
    expect(all[0]).toMatchObject({ id: projectId, myRole: 'manager', memberCount: 3 });
    expect((await outsider.client.get(`/projects/${projectId}`)).status).toBe(404);
  });

  it('manages members and refuses to remove the last manager', async () => {
    expect(
      (
        await ben.client.post(`/projects/${projectId}/members`, {
          userId: outsider.me.id,
          role: 'viewer',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await ana.client.post(`/projects/${projectId}/members`, {
          userId: ben.me.id,
          role: 'viewer',
        })
      ).status,
    ).toBe(409);
    expect((await ana.client.del(`/projects/${projectId}/members/${ana.me.id}`)).status).toBe(409);
  });

  it('nests folders and prevents cycles', async () => {
    const a = await ben.client.post(`/projects/${projectId}/folders`, { name: 'Print' });
    const b = await ben.client.post(`/projects/${projectId}/folders`, {
      name: 'Posters',
      parentId: a.body.id,
    });
    expect(b.body.parentId).toBe(a.body.id);
    expect((await ben.client.patch(`/folders/${a.body.id}`, { parentId: b.body.id })).status).toBe(
      400,
    );
    expect((await vic.client.post(`/projects/${projectId}/folders`, { name: 'Nope' })).status).toBe(
      403,
    );
    expect((await outsider.client.patch(`/folders/${a.body.id}`, { name: 'x' })).status).toBe(404);
    const detail = await ana.client.get(`/projects/${projectId}`);
    expect(detail.body.folders.map((f: { name: string }) => f.name)).toEqual(['Print', 'Posters']);
    expect((await ben.client.del(`/folders/${a.body.id}`)).status).toBe(204);
    expect((await ana.client.get(`/projects/${projectId}`)).body.folders).toHaveLength(0);
  });
});

describe('uploads and rendering', () => {
  let imageProof: string;

  it('resumes an upload across requests and renders the image', async () => {
    const png = await makeImage(1600, 1000);
    const ws = await socket(srv, ben.client);
    const { status } = await tusUpload(
      ana.client,
      { filename: 'Hero banner.png', projectId },
      png,
      3,
    );
    expect(status).toMatchObject({ status: 'done', versionNumber: 1, duplicateOf: null });
    imageProof = status!.proofId;
    await ws.waitFor('proof.created', (d) => d.proof.id === imageProof);
    await renders(srv);
    const ready = await ws.waitFor('render.ready');
    expect(ready.version).toMatchObject({
      renderStatus: 'ready',
      viewer: 'image',
      pageCount: 1,
      width: 1600,
    });
    ws.close();

    const proof = (await ben.client.get(`/proofs/${imageProof}`)).body;
    expect(proof).toMatchObject({ name: 'Hero banner', kind: 'image', versionCount: 1 });
    const v = proof.currentVersion;
    expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(v.pages[0]).toMatchObject({ w: 1600, h: 1000, tiles: null });

    const preview = await ben.client.get(v.pages[0].preview);
    expect(preview.status).toBe(200);
    expect(preview.raw.headers['content-type']).toBe('image/webp');
    expect(preview.raw.headers['content-security-policy']).toContain('sandbox');
    expect(preview.raw.headers['cache-control']).toContain('immutable');
    expect((await outsider.client.get(v.pages[0].preview)).status).toBe(404);
    expect((await ben.client.get(`/versions/${v.id}/r/../../secret`)).status).toBe(404);

    const src = await vic.client.req('GET', v.sourceUrl, undefined, { range: 'bytes=0-7' });
    expect(src.status).toBe(206);
    expect(src.raw.rawPayload.subarray(0, 4).toString('latin1')).toBe('\x89PNG');
    expect(src.raw.headers['content-disposition']).toMatch(/^attachment/);
  });

  it('tiles large images', async () => {
    const { status } = await tusUpload(
      ana.client,
      { filename: 'poster.jpg', projectId },
      await makeImage(5000, 3000, 'jpeg'),
    );
    await renders(srv);
    const v = (await ana.client.get(`/proofs/${status!.proofId}`)).body.currentVersion;
    expect(v.pages[0].tiles).toMatch(/image\.dzi$/);
    const dzi = await ana.client.get(v.pages[0].tiles);
    expect(dzi.raw.body).toContain('Width="5000"');
    const tile = await ana.client.get(
      v.pages[0].tiles.replace('image.dzi', 'image_files/13/0_0.webp'),
    );
    expect(tile.status).toBe(200);
  });

  it('rasterizes SVG and never serves it as active content', async () => {
    const { status } = await tusUpload(
      ben.client,
      { filename: 'logo.svg', projectId },
      Buffer.from(SAMPLE_SVG),
    );
    await renders(srv);
    const v = (await ben.client.get(`/proofs/${status!.proofId}`)).body.currentVersion;
    expect(v).toMatchObject({
      renderStatus: 'ready',
      mime: 'image/svg+xml',
      width: 400,
      height: 300,
    });
    const src = await ben.client.get(v.sourceUrl);
    expect(src.raw.headers['content-disposition']).toMatch(/^attachment/);
    expect(src.raw.headers['content-security-policy']).toContain('sandbox');
  });

  it('warns about duplicates without blocking', async () => {
    const png = await makeImage(1600, 1000);
    const { status } = await tusUpload(
      ana.client,
      { filename: 'Hero banner.png', proofId: imageProof },
      png,
    );
    expect(status).toMatchObject({ status: 'done', versionNumber: 2, duplicateOf: 1 });
    await renders(srv);
  });

  it('refuses unsupported and disguised files with guidance', async () => {
    const pptx = await tusUpload(
      ana.client,
      { filename: 'deck.pptx', projectId },
      Buffer.from('x'),
    );
    expect(pptx.created.status).toBe(415);
    const html = await tusUpload(
      ana.client,
      { filename: 'cat.png', projectId },
      Buffer.from('<html><script>alert(1)</script>'),
    );
    expect(html.last.status).toBe(422);
    expect(html.status).toMatchObject({ status: 'failed', error: { code: 'unsupported_format' } });
    const ai = await tusUpload(
      ana.client,
      { filename: 'logo.ai', projectId },
      Buffer.from('%!PS-3.0\n'),
    );
    expect(ai.status!.error.message).toMatch(/PDF compatibility/);
  });

  it('records typed render failures with a retry', async () => {
    const { status } = await tusUpload(
      ana.client,
      { filename: 'locked.pdf', projectId },
      makePdf(1, { encrypt: true }),
    );
    await renders(srv);
    const v = (await ana.client.get(`/proofs/${status!.proofId}`)).body.currentVersion;
    expect(v).toMatchObject({ renderStatus: 'failed', renderError: { code: 'pdf_encrypted' } });
    expect((await vic.client.post(`/versions/${v.id}/render`)).status).toBe(403);
    const again = await ana.client.post(`/versions/${v.id}/render`);
    expect(again.body.renderStatus).toBe('queued');
    await renders(srv);
  });

  it('enforces upload permissions and size limits', async () => {
    expect(
      (await tusUpload(vic.client, { filename: 'a.png', projectId }, Buffer.from('x'))).created
        .status,
    ).toBe(403);
    expect(
      (await tusUpload(outsider.client, { filename: 'a.png', projectId }, Buffer.from('x'))).created
        .status,
    ).toBe(404);
    await owner.patch('/admin/settings', { maxUploadMb: 1 });
    const big = await tusUpload(
      ana.client,
      { filename: 'a.png', projectId },
      Buffer.alloc(2 * 1024 * 1024),
    );
    expect(big.created.status).toBe(413);
    await owner.patch('/admin/settings', { maxUploadMb: 5120 });
    // Someone else's upload is invisible.
    const mine = await ana.client.req('POST', '/uploads', undefined, {
      'tus-resumable': '1.0.0',
      'upload-length': '10',
      'upload-metadata': `filename ${Buffer.from('a.png').toString('base64')},projectId ${Buffer.from(projectId).toString('base64')}`,
    });
    expect((await ben.client.req('HEAD', mine.raw.headers.location as string)).status).toBe(404);
    expect((await ana.client.del(mine.raw.headers.location as string)).status).toBe(204);
  });
});

describe('threads, realtime and carry-forward', () => {
  let proofId: string;
  let v1: { id: string; pages: unknown[] };

  it('renders a multi-page PDF', async () => {
    const { status } = await tusUpload(
      ana.client,
      { filename: 'Brochure.pdf', projectId },
      makePdf(30),
    );
    proofId = status!.proofId;
    await renders(srv);
    v1 = (await ana.client.get(`/proofs/${proofId}`)).body.currentVersion;
    expect(v1).toMatchObject({ viewer: 'pdf', pageCount: 30, renderStatus: 'ready' });
    const text = await ana.client.get((v1.pages[4] as { text: string }).text);
    expect(text.body.items[0].str).toBe('Page 5');
  });

  it('delivers comments in real time to project members only', async () => {
    const benWs = await socket(srv, ben.client);
    const ottoWs = await socket(srv, outsider.client);
    const t = await ana.client.post(`/versions/${v1.id}/threads`, {
      page: 2,
      shape: { type: 'rect', a: { x: 0.6, y: 0.5 }, b: { x: 0.2, y: 0.3 } },
      color: 3,
      body: 'Make the logo bigger',
    });
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({
      number: 1,
      page: 2,
      at: { x: 0.2, y: 0.3 },
      status: 'open',
      color: 3,
    });
    const got = await benWs.waitFor('thread.created', (d) => d.thread.id === t.body.id);
    expect(got.thread.comments[0].body).toBe('Make the logo bigger');

    const reply = await ben.client.post(`/threads/${t.body.id}/comments`, { body: 'On it' });
    await benWs.waitFor('comment.created', (d) => d.comment.id === reply.body.id);
    expect(
      ottoWs.events.filter((e) => e.type.startsWith('thread.') || e.type.startsWith('comment.')),
    ).toEqual([]);
    benWs.close();
    ottoWs.close();
  });

  it('validates pages and permissions', async () => {
    expect(
      (
        await ana.client.post(`/versions/${v1.id}/threads`, {
          page: 30,
          at: { x: 0.5, y: 0.5 },
          body: 'x',
        })
      ).status,
    ).toBe(400);
    expect(
      (await vic.client.post(`/versions/${v1.id}/threads`, { body: 'Looks good' })).status,
    ).toBe(403);
    expect((await outsider.client.get(`/versions/${v1.id}/threads`)).status).toBe(404);
    const general = await vic.client.get(`/versions/${v1.id}/threads`);
    expect(general.status).toBe(200);
  });

  it('edits keep history and deletes leave a marker', async () => {
    const t = await ben.client.post(`/versions/${v1.id}/threads`, {
      page: 0,
      at: { x: 0.1, y: 0.1 },
      body: 'Typo here',
    });
    const c = t.body.comments[0];
    expect((await ana.client.patch(`/comments/${c.id}`, { body: 'Mine now' })).status).toBe(403);
    const edited = await ben.client.patch(`/comments/${c.id}`, { body: 'Typo in the headline' });
    expect(edited.body.editedAt).toBeTruthy();
    const revs = await srv.ctx.db
      .selectFrom('comment_revisions')
      .selectAll()
      .where('comment_id', '=', c.id)
      .execute();
    expect(revs[0]!.body).toBe('Typo here');
    expect((await owner.del(`/comments/${c.id}`)).status).toBe(204);
    const after = (await ana.client.get(`/versions/${v1.id}/threads`)).body.items.find(
      (x: { id: string }) => x.id === t.body.id,
    );
    expect(after.comments[0]).toMatchObject({ body: '', deletedAt: expect.any(String) });
    // Resolve this one so it isn't carried.
    expect(
      (await ana.client.patch(`/threads/${t.body.id}`, { status: 'resolved' })).body,
    ).toMatchObject({
      status: 'resolved',
      resolvedBy: ana.me.id,
    });
  });

  it('carries open threads across three versions', async () => {
    const original = (await ana.client.get(`/versions/${v1.id}/threads`)).body.items.find(
      (t: { number: number }) => t.number === 1,
    );

    // v2: same layout, fewer pages.
    const r2 = await tusUpload(
      ben.client,
      { filename: 'Brochure v2.pdf', proofId, note: 'Logo bigger' },
      makePdf(10),
    );
    await renders(srv);
    const v2 = r2.status!.versionId;
    const on2 = (await ana.client.get(`/versions/${v2}/threads`)).body.items;
    expect(on2).toHaveLength(1);
    expect(on2[0]).toMatchObject({
      number: 1,
      rootId: original.id,
      carriedFromId: original.id,
      ghost: true,
      positionChanged: false,
      page: 2,
      at: original.at,
      shape: original.shape,
    });
    expect(on2[0].comments.map((c: { body: string }) => c.body)).toEqual([
      'Make the logo bigger',
      'On it',
    ]);

    // A reply on v2 joins the same conversation and confirms the placement.
    await ana.client.post(`/threads/${on2[0].id}/comments`, {
      body: 'Better, still a little small',
    });
    const v1again = (await ana.client.get(`/versions/${v1.id}/threads`)).body.items.find(
      (t: { id: string }) => t.id === original.id,
    );
    expect(v1again.comments).toHaveLength(3);
    expect((await ana.client.get(`/versions/${v2}/threads`)).body.items[0].ghost).toBe(false);

    // v3: landscape pages, so positions may have moved.
    const r3 = await tusUpload(
      ben.client,
      { filename: 'Brochure v3.pdf', proofId },
      makePdf(Array.from({ length: 3 }, () => ({ w: 792, h: 612 }))),
    );
    await renders(srv);
    const v3 = r3.status!.versionId;
    const on3 = (await ana.client.get(`/versions/${v3}/threads`)).body.items;
    expect(on3).toHaveLength(1);
    expect(on3[0]).toMatchObject({
      rootId: original.id,
      carriedFromId: on2[0].id,
      positionChanged: true,
      ghost: true,
    });
    expect(on3[0].comments).toHaveLength(3);

    // The uploader sees what was carried, then resolves the conversation from v3.
    const items = (await ben.client.get(`/versions/${v3}/carry-forward`)).body;
    expect(items).toMatchObject({
      fromNumber: 2,
      items: [{ carriedId: on3[0].id, positionMayHaveChanged: true }],
    });
    expect((await vic.client.post(`/versions/${v3}/carry-forward`, { items: [] })).status).toBe(
      403,
    );
    await ben.client.patch(`/threads/${on3[0].id}`, { status: 'resolved' });
    for (const v of [v1.id, v2, v3]) {
      const t = (await ana.client.get(`/versions/${v}/threads`)).body.items.find(
        (x: { rootId: string }) => x.rootId === original.id,
      );
      expect(t.status).toBe('resolved');
    }

    // Leaving a thread behind removes it from the new version only.
    await ben.client.patch(`/threads/${on3[0].id}`, { status: 'open' });
    await ben.client.post(`/versions/${v3}/carry-forward`, {
      items: [{ threadId: on2[0].id, action: 'leave' }],
    });
    expect((await ana.client.get(`/versions/${v3}/threads`)).body.items).toHaveLength(0);
    expect((await ana.client.get(`/versions/${v2}/threads`)).body.items).toHaveLength(1);
    // …and carrying it again brings it back.
    await ben.client.post(`/versions/${v3}/carry-forward`, {
      items: [{ threadId: on2[0].id, action: 'carry' }],
    });
    expect((await ana.client.get(`/versions/${v3}/threads`)).body.items).toHaveLength(1);

    const proof = (await ana.client.get(`/proofs/${proofId}`)).body;
    expect(proof).toMatchObject({ versionCount: 3, openThreadCount: 1 });
    expect(
      (await ana.client.get(`/proofs/${proofId}/versions`)).body.items.map(
        (v: { number: number }) => v.number,
      ),
    ).toEqual([3, 2, 1]);
  });

  it('makes archived projects read-only', async () => {
    await ana.client.patch(`/projects/${projectId}`, { archived: true });
    expect((await ben.client.post(`/versions/${v1.id}/threads`, { body: 'x' })).status).toBe(403);
    expect(
      (await tusUpload(ben.client, { filename: 'a.png', projectId }, Buffer.from('x'))).created
        .status,
    ).toBe(403);
    await ana.client.patch(`/projects/${projectId}`, { archived: false });
  });

  it('deletes a proof with its files', async () => {
    expect((await vic.client.del(`/proofs/${proofId}`)).status).toBe(403);
    expect((await ana.client.del(`/proofs/${proofId}`)).status).toBe(204);
    expect((await ana.client.get(`/proofs/${proofId}`)).status).toBe(404);
    expect((await ana.client.get(`/versions/${v1.id}/threads`)).status).toBe(404);
  });
});
