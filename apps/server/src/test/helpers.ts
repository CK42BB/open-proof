// SPDX-License-Identifier: AGPL-3.0-only
// Integration-test harness: a real app on a temp data dir, driven with Fastify inject.
// Ported from Chat apps/server/src/test/helpers.ts @ 6faa2f5.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { product } from '@opensuite/brand';
import { buildApp, type BuiltApp } from '../app.js';
import { envKey, loadConfig } from '../config.js';
import { openDatabase } from '../db/index.js';
import { createStorage } from '../modules/files/storage.js';
import type { OpsEnv } from '../modules/ops/backup.js';

export interface TestServer extends BuiltApp {
  dir: string;
  close(): Promise<void>;
}

/** On Postgres, give every test server its own fresh database so test files can run in parallel. */
export async function isolatedPostgres(baseUrl: string) {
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

/**
 * A bare instance (data dir, database, storage) without a running app or migrations, as the CLI
 * sees it: the target for restore and import tests.
 */
export async function tempInstance(
  opts: { sqlite?: boolean } = {},
): Promise<OpsEnv & { dir: string; close(): Promise<void> }> {
  const dir = mkdtempSync(path.join(tmpdir(), `${product.code}-inst-`));
  const pgdb =
    process.env.DATABASE_URL && !opts.sqlite
      ? await isolatedPostgres(process.env.DATABASE_URL)
      : null;
  const config = loadConfig({
    NODE_ENV: 'test',
    [envKey('DATA_DIR')]: dir,
    [envKey('LOG_LEVEL')]: 'silent',
    ...(pgdb ? { DATABASE_URL: pgdb.url } : {}),
  });
  const handle = await openDatabase(config);
  return {
    config,
    handle,
    storage: createStorage(config),
    dir,
    async close() {
      await handle.close();
      // pg's pool resolves end() before its sockets are gone; a forced DROP DATABASE right away
      // can hit a closing client with an unhandled "terminating connection" error.
      if (pgdb) await new Promise((r) => setTimeout(r, 250));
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
  /** Cookies by name (user session, guest session), sent like a browser would. */
  jar = new Map<string, string>();
  readonly ip: string;
  get cookie() {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  set cookie(v: string) {
    this.jar.clear();
    for (const part of v.split(';')) {
      const i = part.indexOf('=');
      if (i > 0) this.jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
    }
  }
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
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (!value || /expires=Thu, 01 Jan 1970/i.test(c) || /max-age=0/i.test(c))
        this.jar.delete(name);
      else this.jar.set(name, value);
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
  put = (url: string, body: unknown = {}) => this.req('PUT', url, body);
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
    // The sample project is the wizard's default; tests opt in (demo/sample.test.ts).
    sampleProject: false,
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
  /** Extra headers on every request (e.g. a bearer token). */
  headers: Record<string, string> = {},
) {
  const enc = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k} ${Buffer.from(String(v)).toString('base64')}`)
    .join(',');
  const created = await c.req('POST', '/uploads', undefined, {
    'tus-resumable': '1.0.0',
    'upload-length': String(bytes.length),
    'upload-metadata': enc,
    ...headers,
  });
  if (created.status !== 201)
    return { created, status: null as null | Record<string, any>, last: created };
  const url = created.raw.headers.location as string;
  const size = Math.ceil(bytes.length / chunks);
  let last = created;
  for (let i = 0; i < chunks; i++) {
    const head = await c.req('HEAD', url, undefined, { 'tus-resumable': '1.0.0', ...headers });
    const offset = Number(head.raw.headers['upload-offset']);
    last = await c.req(
      'PATCH',
      url,
      bytes.subarray(offset, Math.min(bytes.length, offset + size)),
      {
        'tus-resumable': '1.0.0',
        'upload-offset': String(offset),
        'content-type': 'application/offset+octet-stream',
        ...headers,
      },
    );
    if (last.status !== 204) break;
  }
  const status = (await c.req('GET', url, undefined, headers)).body;
  return { created, status, last };
}

/** Wait until every queued render has finished. */
export const renders = (srv: TestServer, ms = 120_000) =>
  srv.ctx.renders.idle(ms, { includeDelayed: true });

/** A WebSocket client that records every event it receives. */
export async function socket(srv: TestServer, c: Client) {
  const events: Array<{ type: string; data: any }> = [];
  // Listen from the first frame: the server may send `hello` before injectWS resolves.
  const ws = await srv.app.injectWS('/api/v1/ws', { headers: { cookie: c.cookie } }, {
    onInit: (w: { on(e: 'message', f: (raw: Buffer) => void): void }) =>
      w.on('message', (raw) => events.push(JSON.parse(raw.toString()))),
  } as never);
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

/** Messages written by SMTP_URL=outbox: (oldest first). */
export function outbox(srv: TestServer): Array<{ to: string; subject: string; text: string }> {
  const file = path.join(srv.dir, 'outbox.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** The newest message to an address, waiting for background sends to finish. */
export async function lastMail(srv: TestServer, to: string) {
  await srv.ctx.tasks.idle();
  const m = outbox(srv)
    .filter((x) => x.to === to)
    .at(-1);
  if (!m) throw new Error(`no mail to ${to}`);
  return m;
}

/** The sign-in code from a review email (/r/<proofId>#k=<code>). */
export const codeFrom = (text: string) => /#k=([\w-]+)/.exec(text)?.[1] ?? '';
export const sixDigits = (text: string) => /\b(\d{6})\b/.exec(text)?.[1] ?? '';
