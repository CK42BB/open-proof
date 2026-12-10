// SPDX-License-Identifier: AGPL-3.0-only
// A signed-in client for in-process seeding (`seed-demo`, the sample project): every request
// goes through the public API with `inject`, exactly as the web app would make it.
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped API responses, read only by seeds */
import type { FastifyInstance } from 'fastify';
import { product } from '@opensuite/brand';

export class Session {
  constructor(
    private app: FastifyInstance,
    readonly ip: string,
    public cookie = '',
  ) {}

  async req<T = any>(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await this.app.inject({
      method: method as 'GET',
      url: `/api/v1${url}`,
      remoteAddress: this.ip,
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
      if (pair?.startsWith(`${product.sessionCookie}=`)) this.cookie = pair;
    }
    if (res.statusCode >= 400)
      throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body.slice(0, 300)}`);
    return { body: (res.body ? JSON.parse(res.body) : null) as T, headers: res.headers };
  }

  post = <T = any>(url: string, body: unknown = {}) =>
    this.req<T>('POST', url, body).then((r) => r.body);
  patch = <T = any>(url: string, body: unknown = {}) =>
    this.req<T>('PATCH', url, body).then((r) => r.body);
  get = <T = any>(url: string) => this.req<T>('GET', url).then((r) => r.body);
  put = <T = any>(url: string, body: unknown = {}) =>
    this.req<T>('PUT', url, body).then((r) => r.body);

  /** Upload through the tus endpoint, like the browser does. */
  async upload(meta: Record<string, string | undefined>, bytes: Buffer) {
    const enc = Object.entries(meta)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k} ${Buffer.from(v!).toString('base64')}`)
      .join(',');
    const created = await this.req('POST', '/uploads', undefined, {
      'tus-resumable': '1.0.0',
      'upload-length': String(bytes.length),
      'upload-metadata': enc,
    });
    const url = String(created.headers.location).replace('/api/v1', '');
    await this.req('PATCH', url, bytes, {
      'tus-resumable': '1.0.0',
      'upload-offset': '0',
      'content-type': 'application/offset+octet-stream',
    });
    return this.get<{ proofId: string; versionId: string }>(url);
  }
}
