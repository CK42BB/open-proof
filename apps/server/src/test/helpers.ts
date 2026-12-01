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
      payload: body === undefined ? undefined : (body as object),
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
