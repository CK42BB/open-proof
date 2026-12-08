// SPDX-License-Identifier: AGPL-3.0-only
// Thin fetch wrapper for the REST API. All UI actions go through the public API.
// Adapted from Chat apps/web/src/lib/api.ts @ 6faa2f5 (CSRF header from the brand corpus).
import { product } from '@opensuite/brand';
import { t } from './i18n';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

type Json = Record<string, unknown> | unknown[];

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);
let onTwoFactorRequired: () => void = () => {};
export const setTwoFactorRequiredHandler = (fn: () => void) => (onTwoFactorRequired = fn);

export async function request<T = unknown>(
  method: string,
  path: string,
  body?: Json,
  opts: {
    signal?: AbortSignal;
    quiet401?: boolean;
    raw?: { body: Blob | string; type: string };
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { [product.csrfHeader]: '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.raw) headers['Content-Type'] = opts.raw.type;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: opts.raw ? opts.raw.body : body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(
      0,
      'network',
      t('Can’t reach the server. Check your connection and try again.'),
    );
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string; details?: unknown };
    if (res.status === 401 && !opts.quiet401 && d.error === 'unauthorized') onUnauthorized();
    if (res.status === 403 && d.error === 'totp_setup_required') onTwoFactorRequired();
    throw new ApiError(
      res.status,
      d.error ?? 'error',
      d.message ?? t('Request failed ({status})', { status: res.status }),
      d.details,
    );
  }
  return data as T;
}

export const api = {
  get: <T = unknown>(p: string, opts?: { signal?: AbortSignal; quiet401?: boolean }) =>
    request<T>('GET', p, undefined, opts),
  post: <T = unknown>(p: string, b: Json = {}) => request<T>('POST', p, b),
  patch: <T = unknown>(p: string, b: Json = {}) => request<T>('PATCH', p, b),
  put: <T = unknown>(p: string, b: Json = {}) => request<T>('PUT', p, b),
  del: <T = unknown>(p: string) => request<T>('DELETE', p),
  /** A raw request body (files), with its own content type. */
  putRaw: <T = unknown>(p: string, body: Blob | string, type: string) =>
    request<T>('PUT', p, undefined, { raw: { body, type } }),
};

export const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : t('Something went wrong. Try again.');
