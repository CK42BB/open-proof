// SPDX-License-Identifier: AGPL-3.0-only
// Outbound HTTP for admin-configured destinations (the OpenChat webhook). Blocks private,
// loopback and link-local addresses at connect time (defeating DNS rebinding), unless the
// operator allowed that host name with OPROOF_OUTBOUND_PRIVATE_HOSTS (for a Chat on the same
// private network). No redirects; time and size limited.
// isPrivateAddress and the lookup guard are ported from Chat apps/server/src/lib/safe-fetch.ts
// @ 7a59d48; safePostJson is new.
import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224 ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return (
    v.startsWith('fc') ||
    v.startsWith('fd') ||
    v.startsWith('fe8') ||
    v.startsWith('fe9') ||
    v.startsWith('fea') ||
    v.startsWith('feb') ||
    v.startsWith('ff')
  );
}

function guardedLookup(allowPrivate: boolean): typeof dnsLookup {
  return ((hostname: string, options: unknown, cb: unknown) => {
    const callback = (typeof options === 'function' ? options : cb) as (
      err: Error | null,
      address?: unknown,
      family?: number,
    ) => void;
    const opts = typeof options === 'object' && options ? (options as object) : {};
    dnsLookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = addresses as unknown as { address: string; family: number }[];
      const bad = !allowPrivate && list.find((a) => isPrivateAddress(a.address));
      if (bad || list.length === 0) return callback(new Error(`Blocked address for ${hostname}`));
      if ((opts as { all?: boolean }).all) return callback(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  }) as typeof dnsLookup;
}

/** POST JSON; resolves with the status code. Throws on blocked addresses, timeouts, redirects. */
export function safePostJson(
  url: string,
  body: unknown,
  o: {
    allowPrivateHosts?: string[];
    timeoutMs?: number;
    userAgent?: string;
    /** Extra request headers (webhook signatures). */
    headers?: Record<string, string>;
    /** Send this exact text instead of serializing `body` (a signature covers these bytes). */
    rawBody?: string;
  } = {},
): Promise<number> {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:')
    return Promise.reject(new Error('Unsupported protocol'));
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const allowPrivate = (o.allowPrivateHosts ?? []).map((h) => h.toLowerCase()).includes(host);
  if (net.isIP(host) && isPrivateAddress(host) && !allowPrivate)
    return Promise.reject(new Error('Blocked address'));
  const payload = Buffer.from(o.rawBody ?? JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const mod = target.protocol === 'https:' ? https : http;
    const req = mod.request(
      target,
      {
        method: 'POST',
        lookup: guardedLookup(allowPrivate),
        timeout: o.timeoutMs ?? 5000,
        headers: {
          'content-type': 'application/json',
          'content-length': String(payload.length),
          'user-agent': o.userAgent ?? 'OpenSuite/1.0',
          ...o.headers,
        },
      },
      (res) => {
        res.resume(); // the body isn't needed (and isn't read: no size risk)
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) return reject(new Error('Redirects are not followed'));
        resolve(status);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

export interface SafeResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: import('node:stream').Readable;
}

/**
 * A guarded request whose response body is streamed (importers: vendor APIs and their file
 * hosts). The caller checks the host against its own allowlist first. Private addresses are
 * refused at connect time; no redirects are followed (the caller decides whether to follow).
 */
export function safeRequest(
  url: string,
  o: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    userAgent?: string;
  } = {},
): Promise<SafeResponse> {
  const target = new URL(url);
  if (target.protocol !== 'https:') return Promise.reject(new Error('Only https is allowed'));
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host) && isPrivateAddress(host)) return Promise.reject(new Error('Blocked address'));
  const payload = o.body !== undefined ? Buffer.from(o.body) : null;
  return new Promise((resolve, reject) => {
    const req = https.request(
      target,
      {
        method: o.method ?? 'GET',
        lookup: guardedLookup(false),
        timeout: o.timeoutMs ?? 60_000,
        headers: {
          'user-agent': o.userAgent ?? 'OpenSuite/1.0',
          ...(payload ? { 'content-length': String(payload.length) } : {}),
          ...o.headers,
        },
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res }),
    );
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end(payload ?? undefined);
  });
}
