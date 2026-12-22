// SPDX-License-Identifier: AGPL-3.0-only
// Outbound HTTP for admin-configured destinations (the OpenChat webhook). Blocks private,
// loopback and link-local addresses at connect time (defeating DNS rebinding), unless the
// operator allowed that host name with OPROOF_OUTBOUND_PRIVATE_HOSTS (for a Chat on the same
// private network). No redirects; time and size limited.
// isPrivateAddress and the lookup guard are ported from Chat apps/server/src/lib/safe-fetch.ts
// @ 7a59d48 (isPrivateAddress updated to match Chat's embedded-IPv4 handling); safePostJson is new.
import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function isPrivateV4(ip: string): boolean {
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

/** Expand an IPv6 address to its eight 16-bit groups, or null if it is not one. */
function ipv6Groups(ip: string): number[] | null {
  let v = ip.toLowerCase();
  const zone = v.indexOf('%');
  if (zone >= 0) v = v.slice(0, zone);
  if (!net.isIPv6(v)) return null;
  // A trailing dotted IPv4 part stands for the last two groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (dotted) {
    const [a, b, c, d] = dotted[1]!.split('.').map(Number) as [number, number, number, number];
    v =
      v.slice(0, dotted.index) +
      (((a << 8) | b) >>> 0).toString(16) +
      ':' +
      ((c << 8) | d).toString(16);
  }
  const [head, tail] = v.includes('::') ? v.split('::') : [v, undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === undefined ? [] : Array(8 - h.length - t.length).fill('0');
  const groups = [...h, ...fill, ...t].map((g) => parseInt(g, 16));
  return groups.length === 8 ? groups : null;
}

/**
 * True for addresses a server-side fetch must never reach: loopback, private, link-local,
 * shared, multicast and reserved ranges, in IPv4 or IPv6 form, including IPv6 forms that
 * embed an IPv4 address (mapped, compatible, NAT64 and 6to4). Anything that is not a valid
 * IP address is treated as private.
 */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isPrivateV4(ip);
  const g = ipv6Groups(ip);
  if (!g) return true;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(8)) return true; // ::
  if (zeros(7) && g[7] === 1) return true; // ::1
  // ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible), 64:ff9b::a.b.c.d (NAT64)
  if (zeros(5) && (g[5] === 0xffff || g[5] === 0)) return isPrivateV4(v4(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return isPrivateV4(v4(g[6]!, g[7]!));
  if (g[0] === 0x2002) return isPrivateV4(v4(g[1]!, g[2]!)); // 6to4
  const first = g[0]!;
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    zeros(5) // other ::/80 reserved forms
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
