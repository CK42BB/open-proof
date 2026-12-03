// SPDX-License-Identifier: AGPL-3.0-only
// Integration-test harness: a real app on a temp data dir, driven with Fastify inject.
// Ported from Chat apps/server/src/test/helpers.ts @ 6faa2f5.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { product } from '@opensuite/brand';
import { buildApp, type BuiltApp } from '../app.js';
import { envKey, loadConfig } from '../config.js';

export interface TestServer extends BuiltApp {
  dir: string;
  close(): Promise<void>;
}

/** On Postgres, give every test server its own fresh database so test files can run in parallel. */
async function isolatedPostgres(baseUrl: string) {
  const pg = (await import('pg')).default;
  const name = `${product.code}_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: baseUrl });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
      await c.end();
    },
  };
}

/** `env` keys without the product prefix are product variables (DATA_DIR → <PREFIX>DATA_DIR). */
export async function startTestServer(
  env: Record<string, string> = {},
  shared: Record<string, string> = {},
): Promise<TestServer> {
  const dir = mkdtempSync(path.join(tmpdir(), `${product.code}-test-`));
  const pgdb = process.env.DATABASE_URL ? await isolatedPostgres(process.env.DATABASE_URL) : null;
  const scoped = Object.fromEntries(Object.entries(env).map(([k, v]) => [envKey(k), v]));
  const config = loadConfig({
    NODE_ENV: 'test',
    [envKey('DATA_DIR')]: dir,
    [envKey('PUBLIC_URL')]: 'http://localhost:8081',
    [envKey('LOG_LEVEL')]: 'silent',
    ...(pgdb ? { DATABASE_URL: pgdb.url } : {}),
    ...scoped,
    ...shared,
  });
  const built = await buildApp(config, { scheduler: false, logger: false });
  await built.app.ready();
  return {
    ...built,
    dir,
    async close() {
      await built.stop();
      await pgdb?.drop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

let clientSeq = 0;

/**
 * A tiny API client with cookie-session handling for app.inject. Each client gets its own
 * address, like a separate browser, so per-IP rate limits apply as they would in production.
 */
export class Client {
  cookie = '';
  readonly ip: string;
  constructor(
    private srv: TestServer,
    ip?: string,
  ) {
    clientSeq += 1;
    this.ip = ip ?? `10.0.${Math.floor(clientSeq / 250)}.${(clientSeq % 250) + 1}`;
  }

  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await this.srv.app.inject({
      method: method as 'GET',
      remoteAddress: this.ip,
      url: url.startsWith('/api/') ? url : `/api/v1${url}`,
      payload: body === undefined ? undefined : Buffer.isBuffer(body) ? body : (body as object),
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(method !== 'GET' ? { [product.csrfHeader.toLowerCase()]: '1' } : {}),
        ...headers,
      },
    });
    const set = res.headers['set-cookie'];
    for (const c of Array.isArray(set) ? set : set ? [set] : []) {
      const [pair] = c.split(';');
      if (pair?.startsWith(`${product.sessionCookie}=`))
        this.cookie = pair.endsWith('=') ? '' : pair;
    }
    let json: any;
    try {
      json = res.body ? JSON.parse(res.body) : null;
    } catch {
      json = res.body;
    }
    return { status: res.statusCode, body: json, raw: res };
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body: unknown = {}) => this.req('POST', url, body);
  patch = (url: string, body: unknown = {}) => this.req('PATCH', url, body);
  del = (url: string) => this.req('DELETE', url);
}

export const PASSWORD = 'correct-horse-battery';

export async function setupOrg(srv: TestServer, extra: Record<string, unknown> = {}) {
  const owner = new Client(srv);
  const r = await owner.post('/setup', {
    orgName: 'Harrow Studio',
    email: 'owner@harrow.test',
    displayName: 'Olive Owner',
    password: PASSWORD,
    ...extra,
  });
  if (r.status !== 200) throw new Error(`setup failed: ${JSON.stringify(r.body)}`);
  return owner;
}

export async function invite(owner: Client, srv: TestServer, name: string, role = 'member') {
  const inv = await owner.post('/invites', { role });
  if (inv.status !== 200) throw new Error(`invite failed: ${JSON.stringify(inv.body)}`);
  const c = new Client(srv);
  const r = await c.post('/auth/register', {
    inviteCode: inv.body.code,
    email: `${name}@harrow.test`,
    displayName: name[0]!.toUpperCase() + name.slice(1),
    password: PASSWORD,
  });
  if (r.status !== 200) throw new Error(`register failed: ${JSON.stringify(r.body)}`);
  return { client: c, me: r.body.me };
}

/** Upload bytes through the tus endpoint, in `chunks` PATCH requests (resuming between them). */
export async function tusUpload(
  c: Client,
  meta: {
    filename: string;
    projectId?: string;
    proofId?: string;
    folderId?: string;
    note?: string;
  },
  bytes: Buffer,
  chunks = 1,
) {
  const enc = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k} ${Buffer.from(String(v)).toString('base64')}`)
    .join(',');
  const created = await c.req('POST', '/uploads', undefined, {
    'tus-resumable': '1.0.0',
    'upload-length': String(bytes.length),
    'upload-metadata': enc,
  });
  if (created.status !== 201)
    return { created, status: null as null | Record<string, any>, last: created };
  const url = created.raw.headers.location as string;
  const size = Math.ceil(bytes.length / chunks);
  let last = created;
  for (let i = 0; i < chunks; i++) {
    const head = await c.req('HEAD', url, undefined, { 'tus-resumable': '1.0.0' });
    const offset = Number(head.raw.headers['upload-offset']);
    last = await c.req(
      'PATCH',
      url,
      bytes.subarray(offset, Math.min(bytes.length, offset + size)),
      {
        'tus-resumable': '1.0.0',
        'upload-offset': String(offset),
        'content-type': 'application/offset+octet-stream',
      },
    );
    if (last.status !== 204) break;
  }
  const status = (await c.get(url)).body;
  return { created, status, last };
}

/** Wait until every queued render has finished. */
export const renders = (srv: TestServer, ms = 120_000) =>
  srv.ctx.renders.idle(ms, { includeDelayed: true });

/** A WebSocket client that records every event it receives. */
export async function socket(srv: TestServer, c: Client) {
  const ws = await srv.app.injectWS('/api/v1/ws', { headers: { cookie: c.cookie } });
  const events: Array<{ type: string; data: any }> = [];
  ws.on('message', (raw: Buffer) => events.push(JSON.parse(raw.toString())));
  return {
    events,
    of: (type: string) => events.filter((e) => e.type === type).map((e) => e.data),
    close: () => ws.terminate(),
    /** Resolves once an event of this type matching `pred` has arrived. */
    async waitFor(type: string, pred: (d: any) => boolean = () => true, ms = 10_000) {
      const end = Date.now() + ms;
      for (;;) {
        const hit = events.find((e) => e.type === type && pred(e.data));
        if (hit) return hit.data;
        if (Date.now() > end) throw new Error(`no ${type} event within ${ms} ms`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
  };
}
