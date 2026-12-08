// SPDX-License-Identifier: AGPL-3.0-only
// Import (M5): archive grouping and safety, the Ziflow and Frame.io sources on recorded
// fixtures (no network), preview → run → report, historical decisions, approximate positions,
// resume after a crash, and undo leaving no trace.
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_VERSION_PATTERNS } from '@opensuite/proof-shared';
import type { SafeResponse } from '../../lib/safe-fetch.js';
import { makeImage } from '../../test/fixtures.js';
import {
  Client,
  invite,
  renders,
  setupOrg,
  startTestServer,
  type TestServer,
} from '../../test/helpers.js';
import { makeZip } from '../../test/zip-writer.js';
import { compilePatterns, groupVersions, modelFromFiles } from './archive.js';
import { Bucket, VendorClient, type Transport } from './http.js';
import { importDeps, importTick } from './service.js';
import { ziflowTimeToMs } from './ziflow.js';

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}/api.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;

const respond = (
  status: number,
  body: Buffer | string,
  headers: Record<string, string> = {},
): SafeResponse => ({
  status,
  headers,
  body: Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body)]),
});

/** Plays back fixtures; file links return generated images. Logs every call. */
function fake(
  api: Record<string, unknown>,
  files: Record<string, Buffer>,
  o: { throttleOnce?: string[] } = {},
) {
  const log: Array<{ url: string; headers: Record<string, string> }> = [];
  const throttled = new Set<string>();
  const transport: Transport = async (url, init) => {
    log.push({ url, headers: init.headers });
    const u = new URL(url);
    if (u.hostname.endsWith('.amazonaws.com') || u.hostname === 'assets.frame.io') {
      const f = files[u.pathname.slice(1)];
      return f ? respond(200, f) : respond(404, 'missing');
    }
    const keep = new URLSearchParams();
    for (const k of ['page', 'after'])
      if (u.searchParams.has(k)) keep.set(k, u.searchParams.get(k)!);
    const key = `${init.method} ${u.pathname}${keep.size ? `?${keep}` : ''}`;
    if (o.throttleOnce?.includes(key) && !throttled.has(key)) {
      throttled.add(key);
      return respond(429, 'slow down', { 'retry-after': '3' });
    }
    if (!(key in api)) return respond(404, '{"error":"not found"}');
    return respond(200, JSON.stringify(api[key]));
  };
  return { transport, log };
}

let srv: TestServer;
let owner: Client;
let alice: { client: Client; me: { id: string } };
const slept: number[] = [];
let png: Record<string, Buffer>;

const COUNTED = [
  'projects',
  'folders',
  'proofs',
  'proof_versions',
  'threads',
  'comments',
  'decisions',
  'proof_stages',
  'participants',
  'guests',
  'import_map',
] as const;

async function counts() {
  const out: Record<string, number> = {};
  for (const t of COUNTED) {
    const r = await srv.ctx.db
      .selectFrom(t)
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow();
    out[t] = Number(r.n);
  }
  return out;
}

async function settle(id: string) {
  for (let i = 0; i < 200; i++) {
    await srv.ctx.tasks.idle();
    const r = await owner.get(`/imports/${id}`);
    if (!['preparing', 'running', 'undoing'].includes(r.body.status)) return r.body;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('import did not settle');
}

beforeAll(async () => {
  srv = await startTestServer({ RATE_LIMIT_PER_MINUTE: '100000' });
  owner = await setupOrg(srv);
  alice = await invite(owner, srv, 'alice');
  importDeps.sleep = async (ms) => void slept.push(ms);
  const [a, b, c, d] = await Promise.all([
    makeImage(64, 48),
    makeImage(80, 60),
    makeImage(40, 40),
    makeImage(90, 30),
  ]);
  png = { 'zp-1': a!, 'zp-2': b!, 'ff-1': a!, 'ff-2': b!, 'ff-3': c!, 'ff-4': d! };
}, 60_000);

afterAll(async () => {
  delete importDeps.transport;
  delete importDeps.sleep;
  await srv?.close();
});

beforeEach(() => {
  slept.length = 0;
});

describe('version grouping', () => {
  const { ok } = compilePatterns(DEFAULT_VERSION_PATTERNS);
  it('groups v2, -r3 and _003 suffixes and orders the versions', () => {
    const g = groupVersions(
      [
        { path: 'a/Poster_v2.png', size: 1 },
        { path: 'a/Poster_v10.png', size: 1 },
        { path: 'a/Poster.png', size: 1 },
        { path: 'a/Flyer-r3.pdf', size: 1 },
        { path: 'a/Flyer-r1.pdf', size: 1 },
        { path: 'a/Card_003.jpg', size: 1 },
        { path: 'a/Card_001.jpg', size: 1 },
        { path: 'a/Logo.svg', size: 1 },
      ],
      ok,
    );
    const by = Object.fromEntries(g.map((x) => [x.name, x.files.map((f) => f.path.slice(2))]));
    expect(by.Poster).toEqual(['Poster.png', 'Poster_v2.png', 'Poster_v10.png']);
    expect(by.Flyer).toEqual(['Flyer-r1.pdf', 'Flyer-r3.pdf']);
    expect(by.Card).toEqual(['Card_001.jpg', 'Card_003.jpg']);
    expect(by.Logo).toEqual(['Logo.svg']);
  });

  it('turns top folders into projects, deeper ones into folders, and unwraps a zipped folder', () => {
    const m = modelFromFiles(
      'export.zip',
      [
        { path: 'Export/Client A/Banners/hero_v1.png', size: 5 },
        { path: 'Export/Client A/Banners/hero_v2.png', size: 6 },
        { path: 'Export/Client B/logo.png', size: 7 },
        { path: 'Export/__MACOSX/._logo.png', size: 1 },
      ],
      DEFAULT_VERSION_PATTERNS,
    );
    expect(m.projects.map((p) => p.name)).toEqual(['Client A', 'Client B']);
    expect(m.projects[0]!.folders.map((f) => f.name)).toEqual(['Banners']);
    expect(m.projects[0]!.proofs[0]!.versions.map((v) => v.file.name)).toEqual([
      'hero_v1.png',
      'hero_v2.png',
    ]);
    // Files are still read from where they are in the archive.
    expect(m.projects[0]!.proofs[0]!.versions[0]!.file.ref).toBe(
      'Export/Client A/Banners/hero_v1.png',
    );
  });

  it('reports patterns without the name and n groups', () => {
    const m = modelFromFiles('x.zip', [{ path: 'a.png', size: 1 }], ['^(.+)v(\\d+)$']);
    expect(m.warnings[0]).toMatch(/ignored/);
  });
});

describe('vendor HTTP client', () => {
  it('waits on Retry-After for a 429 and gives up after 6 attempts', async () => {
    const waits: number[] = [];
    let n = 0;
    const c = new VendorClient({
      hosts: ['api.example.test'],
      limits: { default: [1000, 1000] },
      sleep: async (ms) => void waits.push(ms),
      transport: async () =>
        ++n <= 2 ? respond(429, '', { 'retry-after': '7' }) : respond(200, '{"ok":1}'),
    });
    expect(await c.json('https://api.example.test/x')).toEqual({ ok: 1 });
    expect(waits.filter((w) => w === 7000)).toHaveLength(2);
    const always = new VendorClient({
      hosts: ['api.example.test'],
      limits: { default: [1000, 1000] },
      sleep: async () => {},
      transport: async () => respond(429, ''),
    });
    await expect(always.json('https://api.example.test/x')).rejects.toThrow(/too many requests/);
    expect(always.calls).toBe(6);
  });

  it('refuses hosts the source does not allow and plain http', async () => {
    const c = new VendorClient({
      hosts: ['api.example.test'],
      limits: {},
      transport: async () => respond(200, '{}'),
    });
    await expect(c.json('https://evil.example/x')).rejects.toThrow(/not a host/);
    await expect(c.json('http://api.example.test/x')).rejects.toThrow(/not a host/);
  });

  it('spaces calls out to the documented limit', async () => {
    let t = 0;
    const waits: number[] = [];
    const b = new Bucket(
      2,
      1000,
      async (ms) => {
        waits.push(ms);
        t += ms;
      },
      () => t,
    );
    await b.take();
    await b.take();
    await b.take();
    expect(waits).toEqual([500, 500]);
  });

  it('drops the credential when a download redirects to another host', async () => {
    const seen: Array<Record<string, string>> = [];
    const c = new VendorClient({
      hosts: ['api.example.test', 'files.example.test'],
      limits: {},
      sleep: async () => {},
      transport: async (url, init) => {
        seen.push(init.headers);
        return url.includes('api.')
          ? respond(302, '', { location: 'https://files.example.test/f' })
          : respond(200, 'bytes');
      },
    });
    await c.stream('https://api.example.test/dl', { authorization: 'Bearer secret' });
    expect(seen[1]).toEqual({});
  });

  it('reads Ziflow times', () => {
    expect(ziflowTimeToMs('00:01:02.5')).toBe(62_500);
    expect(ziflowTimeToMs('bad')).toBeNull();
  });
});

describe('archive import', () => {
  it('previews, runs, reports and undoes a zip, refusing unsafe paths', async () => {
    const before = await counts();
    const zip = makeZip([
      { name: 'Spring/Banners/hero_v1.png', data: png['zp-1']!, deflate: true },
      { name: 'Spring/Banners/hero_v2.png', data: png['zp-2']! },
      { name: 'Spring/notes.txt', data: Buffer.from('not reviewable') },
      { name: '../evil.png', data: png['ff-3']! },
      { name: '/etc/passwd', data: Buffer.from('x') },
      { name: 'Autumn/card.png', data: png['ff-3']!, deflate: true },
    ]);
    const up = await owner.req('POST', '/imports/archive?name=Studio%20export', zip, {
      'content-type': 'application/zip',
    });
    expect(up.status).toBe(201);
    const ready = await settle(up.body.id);
    expect(ready.status).toBe('ready');
    expect(ready.preview.projects.map((p: { name: string }) => p.name).sort()).toEqual([
      'Autumn',
      'Spring',
    ]);
    const spring = ready.preview.projects.find((p: { name: string }) => p.name === 'Spring');
    expect(spring).toMatchObject({ proofs: 2, versions: 3, folders: 1 });
    expect(ready.preview.unconvertible).toEqual([
      expect.objectContaining({ count: 2, reason: expect.stringMatching(/unsafe path/) }),
    ]);

    // Members can't touch imports.
    expect((await alice.client.get(`/imports/${up.body.id}`)).status).toBe(403);

    expect((await owner.post(`/imports/${up.body.id}/run`)).status).toBe(202);
    const done = await settle(up.body.id);
    expect(done.status).toBe('done');
    expect(done.report.created).toMatchObject({ projects: 2, folders: 1, proofs: 2, versions: 3 });
    expect(done.report.skipped).toEqual([
      expect.objectContaining({
        name: expect.stringContaining('notes.txt'),
        reason: expect.stringMatching(/can’t review/),
      }),
    ]);
    await renders(srv);
    const hero = await srv.ctx.db
      .selectFrom('proofs')
      .innerJoin('proof_versions', 'proof_versions.proof_id', 'proofs.id')
      .select([
        'proofs.name',
        'proof_versions.number',
        'proof_versions.render_status',
        'proof_versions.sha256',
      ])
      .where('proofs.name', '=', 'hero')
      .orderBy('number')
      .execute();
    expect(hero.map((h) => [h.number, h.render_status])).toEqual([
      [1, 'ready'],
      [2, 'ready'],
    ]);

    const undone = await owner.post(`/imports/${up.body.id}/undo`);
    expect(undone.body.status).toBe('undone');
    expect(await counts()).toEqual(before);
    expect((await owner.del(`/imports/${up.body.id}`)).status).toBe(204);
  }, 60_000);

  it('refuses a zip bomb', async () => {
    const zip = makeZip([
      { name: 'bomb.png', data: Buffer.alloc(4000), deflate: true, declaredSize: 50 * 1024 * 1024 },
    ]);
    const up = await owner.req('POST', '/imports/archive', zip, {
      'content-type': 'application/zip',
    });
    const r = await settle(up.body.id);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/ZIP bomb/);
    await owner.del(`/imports/${up.body.id}`);
  });

  it('resumes after a crash without duplicating anything', async () => {
    const before = await counts();
    const zip = makeZip([
      { name: 'Alpha/a_v1.png', data: png['zp-1']! },
      { name: 'Alpha/a_v2.png', data: png['zp-2']! },
      { name: 'Beta/b.png', data: png['ff-3']! },
      { name: 'Beta/sub/c.png', data: png['ff-4']! },
    ]);
    const up = await owner.req('POST', '/imports/archive', zip, {
      'content-type': 'application/zip',
    });
    await settle(up.body.id);
    // The third file "crashes" the run (in the second project).
    const enqueue = srv.ctx.renders.enqueue.bind(srv.ctx.renders);
    let n = 0;
    srv.ctx.renders.enqueue = async (id: string) => {
      if (++n === 3) throw new Error('simulated crash');
      return enqueue(id);
    };
    await owner.post(`/imports/${up.body.id}/run`);
    const failed = await settle(up.body.id);
    srv.ctx.renders.enqueue = enqueue;
    expect(failed.status).toBe('failed');
    const half = await srv.ctx.db
      .selectFrom('imports')
      .select('checkpoint_json')
      .where('id', '=', up.body.id)
      .executeTakeFirstOrThrow();
    expect(JSON.parse(half.checkpoint_json)).toEqual(['Alpha']);

    // As after a restart: the run is "running" with an expired lease; the scheduler resumes it.
    await srv.ctx.db
      .updateTable('imports')
      .set({ status: 'running', locked_until: null })
      .where('id', '=', up.body.id)
      .execute();
    await importTick(srv.ctx);
    const done = await settle(up.body.id);
    expect(done.status).toBe('done');
    const names = await srv.ctx.db
      .selectFrom('proofs')
      .select('name')
      .where('name', 'in', ['a', 'b', 'c'])
      .execute();
    expect(names.map((x) => x.name).sort()).toEqual(['a', 'b', 'c']);
    const projects = await srv.ctx.db
      .selectFrom('projects')
      .select('name')
      .where('name', 'in', ['Alpha', 'Beta'])
      .execute();
    expect(projects).toHaveLength(2);
    await renders(srv);
    await owner.post(`/imports/${up.body.id}/undo`);
    expect(await counts()).toEqual(before);
  }, 60_000);

  it('imports into an existing project, one folder per source project', async () => {
    const before = await counts();
    const p = await owner.post('/projects', { name: 'Archive target' });
    const mid = await counts();
    const zip = makeZip([{ name: 'Gamma/g.png', data: png['ff-3']! }]);
    const up = await owner.req('POST', '/imports/archive', zip, {
      'content-type': 'application/zip',
    });
    await settle(up.body.id);
    expect((await owner.patch(`/imports/${up.body.id}`, { intoProjectId: p.body.id })).status).toBe(
      200,
    );
    await owner.post(`/imports/${up.body.id}/run`);
    const done = await settle(up.body.id);
    expect(done.report.created.projects ?? 0).toBe(0);
    const proof = await srv.ctx.db
      .selectFrom('proofs')
      .selectAll()
      .where('name', '=', 'g')
      .executeTakeFirstOrThrow();
    expect(proof.project_id).toBe(p.body.id);
    await renders(srv);
    await owner.post(`/imports/${up.body.id}/undo`);
    expect(await counts()).toEqual(mid);
    expect(before.projects! + 1).toBe(mid.projects);
  }, 60_000);
});

describe('Ziflow import (recorded fixtures)', () => {
  it('imports people, versions, comments and historical decisions; undo restores a clean state', async () => {
    const before = await counts();
    const f = fake(fixture('ziflow'), png, { throttleOnce: ['GET /v1/proofs?page=2'] });
    importDeps.transport = f.transport;
    const start = await owner.post('/imports', { source: 'ziflow', credential: 'zf-test-key-123' });
    expect(start.status).toBe(201);
    const ready = await settle(start.body.id);
    expect(ready.status).toBe('ready');
    // The API key goes in the documented header; the 429 was waited out.
    expect(f.log[0]!.headers.apikey).toBe('zf-test-key-123');
    expect(slept).toContain(3000);

    const pv = ready.preview;
    expect(pv.projects).toEqual([
      expect.objectContaining({ name: 'Spring campaign', proofs: 1, versions: 2, folders: 1 }),
    ]);
    const people = Object.fromEntries(pv.people.map((p: { email: string }) => [p.email, p]));
    expect(people['alice@harrow.test']).toMatchObject({ mapTo: alice.me.id, matchedBy: 'email' });
    expect(people['bob@client.example']).toMatchObject({ mapTo: 'guest', internal: false });
    expect(people['carol@harrow.test']).toMatchObject({ mapTo: 'guest', internal: true });
    expect(pv.unconvertible.map((u: { what: string }) => u.what).sort()).toEqual([
      'drawings on comments',
      'website proofs',
    ]);

    await owner.post(`/imports/${start.body.id}/run`);
    const done = await settle(start.body.id);
    expect(done.status).toBe('done');
    expect(done.report.created).toMatchObject({
      projects: 1,
      proofs: 1,
      versions: 2,
      threads: 3,
      decisions: 3,
    });
    expect(done.report.approximate).toHaveLength(1);
    expect(done.report.warnings.join(' ')).toMatch(
      /Carol Cedar <carol@harrow.test>.*no account here/,
    );
    // Fresh download links were asked for just before each download; no key went to the file host.
    const downloads = f.log.filter((l) => new URL(l.url).hostname.endsWith('.amazonaws.com'));
    expect(downloads.map((d) => new URL(d.url).searchParams.get('X-Amz-Signature'))).toEqual([
      'fresh',
      'fresh',
    ]);
    expect(downloads.every((d) => !d.headers.apikey)).toBe(true);
    // The credential is gone once the run finished.
    const row = await srv.ctx.db
      .selectFrom('imports')
      .selectAll()
      .where('id', '=', start.body.id)
      .executeTakeFirstOrThrow();
    expect(row.credentials_enc).toBeNull();

    const proof = await srv.ctx.db
      .selectFrom('proofs')
      .selectAll()
      .where('name', '=', 'Spring banner')
      .executeTakeFirstOrThrow();
    expect(proof.owner_id).toBe(alice.me.id);
    expect(proof.status).toBe('approved_with_changes');
    const threads = await srv.ctx.db
      .selectFrom('threads')
      .selectAll()
      .where('proof_id', '=', proof.id)
      .orderBy('created_at')
      .execute();
    const [marker, internal, timed] = threads;
    expect(marker).toMatchObject({
      approximate: 1,
      anchor_x: 0.5,
      anchor_y: 0.5,
      status: 'resolved',
      author_type: 'guest',
    });
    expect(internal).toMatchObject({
      visibility: 'internal',
      author_type: 'user',
      author_id: alice.me.id,
    });
    expect(timed).toMatchObject({ time_start_ms: 1500 });
    const markerComments = await srv.ctx.db
      .selectFrom('comments')
      .selectAll()
      .where('thread_id', '=', marker!.id)
      .orderBy('created_at')
      .execute();
    expect(markerComments.map((c) => c.body)).toEqual([
      'Logo needs more room.\n\n(drawing not imported)',
      'Done in v2.',
    ]);
    expect(markerComments[0]!.created_at).toBe('2026-03-02T10:00:00Z');

    const decisions = await srv.ctx.db
      .selectFrom('decisions')
      .innerJoin('proof_versions', 'proof_versions.id', 'decisions.version_id')
      .select([
        'decisions.id',
        'decisions.decision',
        'decisions.imported',
        'decisions.version_sha256',
        'decisions.superseded_by',
        'decisions.principal_email_snapshot',
        'decisions.stage_name',
        'decisions.created_at',
        'proof_versions.sha256',
      ])
      .where('decisions.proof_id', '=', proof.id)
      .orderBy('decisions.created_at')
      .execute();
    expect(decisions.map((d) => [d.principal_email_snapshot, d.decision])).toEqual([
      ['bob@client.example', 'changes_required'],
      ['bob@client.example', 'approved'],
      ['carol@harrow.test', 'approved_with_changes'],
    ]);
    expect(decisions.every((d) => d.imported === 1 && d.version_sha256 === d.sha256)).toBe(true);
    expect(decisions.every((d) => d.stage_name === 'Client review')).toBe(true);
    expect(decisions[0]!.superseded_by).toBe(decisions[1]!.id);
    expect(decisions[1]!.superseded_by).toBeNull();

    await renders(srv);
    await owner.post(`/imports/${start.body.id}/undo`);
    expect(await counts()).toEqual(before);
  }, 60_000);

  it('says so when the key is refused', async () => {
    importDeps.transport = async () => respond(401, '{"error":"unauthorized"}');
    const start = await owner.post('/imports', { source: 'ziflow', credential: 'zf-wrong-key' });
    const r = await settle(start.body.id);
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/refused the credential/);
    await owner.del(`/imports/${start.body.id}`);
  });
});

describe('Frame.io import (recorded fixtures)', () => {
  it('follows cursor pages and version stacks, converts frames and anchors, and undoes cleanly', async () => {
    const before = await counts();
    const f = fake(fixture('frameio'), png);
    importDeps.transport = f.transport;
    const start = await owner.post('/imports', {
      source: 'frameio',
      credential: 'fio-access-token',
    });
    const ready = await settle(start.body.id);
    expect(ready.status).toBe('ready');
    expect(f.log[0]!.headers.authorization).toBe('Bearer fio-access-token');
    // Every page asks for the page size again (the next link carries only the cursor).
    const page2 = f.log.find((l) => l.url.includes('after=cur-2'))!;
    expect(new URL(page2.url).searchParams.get('page_size')).toBe('100');
    expect(ready.preview.projects).toEqual([
      expect.objectContaining({ name: 'Launch film', proofs: 3, versions: 4, folders: 1 }),
    ]);

    await owner.post(`/imports/${start.body.id}/run`);
    const done = await settle(start.body.id);
    expect(done.status).toBe('done');
    expect(done.report.created).toMatchObject({
      projects: 1,
      proofs: 2,
      versions: 3,
      threads: 2,
      comments: 3,
    });
    expect(done.report.skipped).toEqual([
      expect.objectContaining({
        name: 'still-01 v1',
        reason: expect.stringMatching(/download link/),
      }),
    ]);
    const teaser = await srv.ctx.db
      .selectFrom('proofs')
      .selectAll()
      .where('name', '=', 'Teaser poster')
      .executeTakeFirstOrThrow();
    const ts = await srv.ctx.db
      .selectFrom('threads')
      .selectAll()
      .where('proof_id', '=', teaser.id)
      .orderBy('created_at')
      .execute();
    expect(ts[0]).toMatchObject({
      anchor_x: 0.25,
      anchor_y: 0.75,
      approximate: 0,
      status: 'resolved',
    });
    expect(ts[1]).toMatchObject({ frame_start: 24, frame_end: 33 });
    // No decisions in the source: the proof stays a draft.
    expect(teaser.status).toBe('draft');

    await renders(srv);
    await owner.post(`/imports/${start.body.id}/undo`);
    expect(await counts()).toEqual(before);
  }, 60_000);
});
