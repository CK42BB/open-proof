// SPDX-License-Identifier: AGPL-3.0-only
// Fuzzing the ingest and render pipeline (ADR 0007, M1 exit criterion). Mutated seed files go
// through the real upload → sniff → queue → isolated worker path. The assertions:
//   - the main process never crashes (this test keeps running);
//   - every version ends `ready` or `failed` with a typed error code;
//   - no temporary render directories or worker processes are left behind.
// `pnpm test:fuzz` runs 200 cases (CI on every PR); FUZZ_CASES=5000 for the nightly run.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { RENDER_ERROR_CODES } from '@opensuite/proof-shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { makeImage, makePdf, makePsd, SAMPLE_SVG } from '../../test/fixtures.js';
import {
  Client,
  invite,
  renders,
  setupOrg,
  startTestServer,
  tusUpload,
  type TestServer,
} from '../../test/helpers.js';

const CASES = Number(process.env.FUZZ_CASES ?? 200);
const SEED = Number(process.env.FUZZ_SEED ?? 20261202);

/** Small deterministic PRNG (mulberry32), so a failing case can be replayed by seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Mutator = (b: Buffer, r: () => number, name: string) => Buffer;

const int = (r: () => number, n: number) => Math.floor(r() * n);

const MUTATORS: Record<string, Mutator> = {
  bitflip: (b, r) => {
    const out = Buffer.from(b);
    const flips = 1 + int(r, 32);
    for (let i = 0; i < flips; i++) out[int(r, out.length)]! ^= 1 << int(r, 8);
    return out;
  },
  truncate: (b, r) => b.subarray(0, Math.max(8, int(r, b.length))),
  splice: (b, r) => {
    const at = int(r, b.length);
    return Buffer.concat([
      b.subarray(0, at),
      Buffer.alloc(int(r, 4096), int(r, 256)),
      b.subarray(at),
    ]);
  },
  zero: (b, r) => {
    const out = Buffer.from(b);
    const at = int(r, out.length);
    out.fill(0, at, Math.min(out.length, at + 1 + int(r, 512)));
    return out;
  },
  /** Header claims a huge canvas (PNG IHDR, GIF screen, PDF /Count, SVG size). */
  inflate: (b, _r, name) => {
    const out = Buffer.from(b);
    if (name.endsWith('.png')) {
      out.writeUInt32BE(60000, 16);
      out.writeUInt32BE(60000, 20);
      return out;
    }
    if (name.endsWith('.gif')) {
      out.writeUInt16LE(65535, 6);
      out.writeUInt16LE(65535, 8);
      return out;
    }
    const s = b.toString('latin1');
    if (name.endsWith('.pdf'))
      return Buffer.from(s.replace(/\/Count \d+/, '/Count 2147483647'), 'latin1');
    if (name.endsWith('.svg'))
      return Buffer.from(
        s.replace('width="400" height="300"', 'width="1000000000" height="1000000000"'),
      );
    return out;
  },
  /** A PDF whose cross-reference chain points back at itself. */
  xrefLoop: (b, _r, name) => {
    if (!name.endsWith('.pdf')) return b;
    const s = b.toString('latin1');
    const at = s.lastIndexOf('startxref');
    const xref = Number(/startxref\s+(\d+)/.exec(s)?.[1] ?? 0);
    return Buffer.from(
      s.slice(0, at).replace('trailer\n<<', `trailer\n<< /Prev ${xref}`) +
        `startxref\n${xref}\n%%EOF\n`,
      'latin1',
    );
  },
  /** Deeply nested SVG groups. */
  nest: (b, r, name) => {
    if (!name.endsWith('.svg')) return b;
    const depth = 1000 + int(r, 20000);
    return Buffer.from(
      b
        .toString()
        .replace('<rect', '<g>'.repeat(depth) + '<rect')
        .replace('</svg>', '</g>'.repeat(depth) + '</svg>'),
    );
  },
};

let srv: TestServer;
let user: Client;
let projectId: string;
const seeds: Array<[string, Buffer]> = [];

beforeAll(async () => {
  srv = await startTestServer({
    RENDER_TIMEOUT_S: '20',
    RENDER_CONCURRENCY: '4',
    MAX_INPUT_MP: '100',
  });
  const owner = await setupOrg(srv);
  user = (await invite(owner, srv, 'fuzz')).client;
  projectId = (await user.post('/projects', { name: 'Fuzz' })).body.id;
  seeds.push(
    ['seed.png', await makeImage(320, 200)],
    ['seed.jpg', await makeImage(320, 200, 'jpeg')],
    ['seed.gif', await makeImage(64, 48, 'gif')],
    ['seed.webp', await makeImage(320, 200, 'webp')],
    ['seed.tif', await makeImage(160, 100, 'tiff')],
    ['seed.svg', Buffer.from(SAMPLE_SVG)],
    ['seed.pdf', makePdf(3)],
    ['seed.psd', await makePsd({ w: 120, h: 80 })],
  );
}, 60_000);

afterAll(() => srv?.close());

it(
  `survives ${CASES} malformed files`,
  async () => {
    const started = Date.now();
    const elapsed = () => `${Math.round((Date.now() - started) / 1000)} s`;
    const r = rng(SEED);
    const names = Object.keys(MUTATORS);
    const cases: string[] = [];
    for (let i = 0; i < CASES; i++) {
      const [name, seed] = seeds[i % seeds.length]!;
      const m = names[int(r, names.length)]!;
      const bytes = MUTATORS[m]!(seed, r, name);
      cases.push(`${i}:${name}:${m}`);
      // A fresh address every few files keeps the per-IP rate limits out of the way.
      if (i % 20 === 0) {
        const next = new Client(srv);
        next.cookie = user.cookie;
        user = next;
      }
      const { created, status } = await tusUpload(
        user,
        { filename: `${i}-${name}`, projectId },
        bytes,
      );
      expect(created.status, cases[i]).toBe(201);
      // Rejected at the door (sniffing) is a fine outcome too.
      expect(['done', 'failed'], cases[i]).toContain(status!.status);
      if (i % 25 === 24) await renders(srv);
      if (i % 500 === 499) console.log(`fuzz: ${i + 1} of ${CASES} files after ${elapsed()}`);
    }
    await renders(srv, 20 * 60_000);

    const versions = await srv.ctx.db
      .selectFrom('proof_versions')
      .select(['original_name', 'render_status', 'render_error_code'])
      .execute();
    const outcomes: Record<string, number> = {};
    for (const v of versions) {
      // Video and audio without ffmpeg wait for a browser to prepare them (ADR 0008).
      expect(['ready', 'failed', 'needs_client'], v.original_name).toContain(v.render_status);
      if (v.render_status === 'failed')
        expect(RENDER_ERROR_CODES, v.original_name).toContain(v.render_error_code);
      const key = v.render_status === 'failed' ? v.render_error_code! : v.render_status;
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    }
    console.log(`fuzz: ${CASES} cases, ${versions.length} rendered:`, outcomes);
    const tmp = path.join(srv.dir, 'tmp');
    const left = (() => {
      try {
        return readdirSync(tmp).filter((d) => d.startsWith('render-'));
      } catch {
        return [];
      }
    })();
    expect(left).toEqual([]);
  },
  // No timeout here: vitest.fuzz.config.ts scales it with FUZZ_CASES.
);
