// SPDX-License-Identifier: AGPL-3.0-only
// The HTTP client every vendor source uses (skill proof-importers §3): only hosts the source
// allows, through the SSRF guard; a token bucket per endpoint family at or below the vendor's
// documented limit; retries on 429 and 5xx honouring Retry-After, exponential backoff with
// jitter, at most 6 attempts. Tests replace the transport with recorded fixtures (no network).
import type { Readable } from 'node:stream';
import { product } from '@opensuite/brand';
import { safeRequest, type SafeResponse } from '../../lib/safe-fetch.js';

export interface Transport {
  (
    url: string,
    init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
  ): Promise<SafeResponse>;
}

export const networkTransport: Transport = (url, init) =>
  safeRequest(url, { ...init, userAgent: `${product.name}-Import/1.0`, timeoutMs: 120_000 });

export class VendorError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A simple token bucket: `perWindow` calls per `windowMs`, spread out. */
export class Bucket {
  private next = 0;
  constructor(
    private perWindow: number,
    private windowMs: number,
    private sleep: (ms: number) => Promise<void>,
    private now: () => number,
  ) {}
  async take() {
    const gap = this.windowMs / this.perWindow;
    const t = this.now();
    const at = Math.max(t, this.next);
    this.next = at + gap;
    if (at > t) await this.sleep(at - t);
  }
}

export interface ClientOptions {
  /** Host names (or `*.suffix`) this source may call. Anything else is refused. */
  hosts: string[];
  transport?: Transport;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Endpoint family → [calls, per ms]. `default` applies to the rest. */
  limits: Record<string, [number, number]>;
  maxAttempts?: number;
}

/** What tests may replace: the network, and the clock the rate limiter waits on. */
export type ClientDeps = Partial<Pick<ClientOptions, 'transport' | 'sleep' | 'now'>>;

export const hostAllowed = (url: string, hosts: string[]) => {
  let h: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    h = u.hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) : h === p));
};

async function readAll(stream: Readable, limit = 32 * 1024 * 1024) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    n += (c as Buffer).length;
    if (n > limit) throw new Error('response too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class VendorClient {
  private buckets = new Map<string, Bucket>();
  private transport: Transport;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  /** Requests made (tests check the bucket and retry behaviour). */
  calls = 0;

  constructor(private o: ClientOptions) {
    this.transport = o.transport ?? networkTransport;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
  }

  private bucket(family: string) {
    let b = this.buckets.get(family);
    if (!b) {
      const [n, ms] = this.o.limits[family] ?? this.o.limits.default ?? [60, 60_000];
      b = new Bucket(n, ms, this.sleep, this.now);
      this.buckets.set(family, b);
    }
    return b;
  }

  /** One request with retries. Returns the response with its body unread. */
  async request(
    url: string,
    init: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      family?: string;
    } = {},
  ): Promise<SafeResponse> {
    if (!hostAllowed(url, this.o.hosts))
      throw new VendorError(
        `Refused to call ${new URL(url).hostname}: not a host this import may use`,
        0,
      );
    const max = this.o.maxAttempts ?? 6;
    for (let attempt = 1; ; attempt++) {
      await this.bucket(init.family ?? 'default').take();
      this.calls++;
      let res: SafeResponse;
      try {
        res = await this.transport(url, {
          method: init.method ?? 'GET',
          headers: init.headers ?? {},
          ...(init.body !== undefined ? { body: init.body } : {}),
        });
      } catch (err) {
        if (attempt >= max) throw new VendorError((err as Error).message, 0);
        await this.sleep(this.backoff(attempt));
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        res.body.resume();
        if (attempt >= max)
          throw new VendorError(
            res.status === 429
              ? 'The service kept saying “too many requests”. Try again later.'
              : `The service had an error (HTTP ${res.status}). Try again later.`,
            res.status,
          );
        const ra = Number(res.headers['retry-after']);
        await this.sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : this.backoff(attempt));
        continue;
      }
      return res;
    }
  }

  private backoff(attempt: number) {
    const base = Math.min(60_000, 1000 * 2 ** (attempt - 1));
    return base / 2 + Math.random() * (base / 2);
  }

  async json<T>(url: string, init: Parameters<VendorClient['request']>[1] = {}): Promise<T> {
    const res = await this.request(url, init);
    const text = await readAll(res.body);
    if (res.status === 401 || res.status === 403)
      throw new VendorError(
        'The service refused the credential. Check it’s correct, hasn’t expired, and belongs to an account with access to the projects.',
        res.status,
      );
    if (res.status === 402)
      throw new VendorError(
        'The service says API access isn’t included in this account’s plan.',
        402,
      );
    if (res.status < 200 || res.status >= 300)
      throw new VendorError(`The service answered HTTP ${res.status}.`, res.status);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new VendorError('The service sent something that isn’t JSON.', res.status);
    }
  }

  /** Download a file. Follows up to 3 redirects, each to an allowed host only. */
  async stream(
    url: string,
    headers: Record<string, string> = {},
    family = 'download',
  ): Promise<Readable> {
    let u = url;
    for (let hop = 0; hop < 4; hop++) {
      const res = await this.request(u, { headers, family });
      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        res.body.resume();
        u = new URL(res.headers.location, u).toString();
        // Signed file links must not carry the API credential to another host.
        headers = {};
        continue;
      }
      if (res.status !== 200) {
        res.body.resume();
        throw new VendorError(`The file download answered HTTP ${res.status}.`, res.status);
      }
      return res.body;
    }
    throw new VendorError('The file download redirected too many times.', 0);
  }
}
