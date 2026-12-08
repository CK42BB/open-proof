// SPDX-License-Identifier: AGPL-3.0-only
// CLI commands that talk to a running server over its public API with an API token (PRD §11
// "CLI family": upload, proofs list). They need no database or data directory, so render farms
// and CI runners can use them: set <PREFIX>URL and <PREFIX>TOKEN, or pass --url and --token.
// Uploads use the same resumable tus endpoint as the web app, in chunks, resuming after errors.
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { product } from '@opensuite/brand';
import type { Proof, UploadStatus, Version } from '@opensuite/proof-shared';

export const CHUNK = 8 * 1024 * 1024;
const TUS = { 'tus-resumable': '1.0.0' };

export class RemoteError extends Error {}

export interface Remote {
  url: string;
  token: string;
  /** Injected in tests (app.inject); the real thing uses fetch. */
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

export function remoteFrom(values: { url?: string; token?: string }, env = process.env): Remote {
  const url = values.url ?? env[`${product.envPrefix}URL`] ?? env[`${product.envPrefix}PUBLIC_URL`];
  const token = values.token ?? env[`${product.envPrefix}TOKEN`];
  if (!url)
    throw new RemoteError(
      `Say which server: --url https://proof.example.com, or set ${product.envPrefix}URL.`,
    );
  if (!token)
    throw new RemoteError(
      `Give an API token with the "proofs:write" scope: --token, or set ${product.envPrefix}TOKEN. Create one in Settings → API tokens.`,
    );
  return { url: url.replace(/\/+$/, ''), token };
}

async function call(
  r: Remote,
  method: string,
  pathname: string,
  init: { headers?: Record<string, string>; body?: Uint8Array | string } = {},
) {
  const f = r.fetch ?? fetch;
  const res = await f(pathname.startsWith('http') ? pathname : `${r.url}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${r.token}`, ...init.headers },
    body: init.body as BodyInit | undefined,
  });
  return res;
}

async function json<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg =
      (body as { message?: string } | null)?.message ?? (text.slice(0, 200) || res.statusText);
    if (res.status === 401)
      throw new RemoteError(
        `${what}: the token was refused. Check it hasn’t expired or been revoked.`,
      );
    throw new RemoteError(`${what}: ${msg} (HTTP ${res.status})`);
  }
  return body as T;
}

const metaHeader = (meta: Record<string, string | undefined>) =>
  Object.entries(meta)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k} ${Buffer.from(String(v)).toString('base64')}`)
    .join(',');

export interface UploadOptions {
  file: string;
  projectId?: string;
  proofId?: string;
  folderId?: string;
  note?: string;
  /** With projectId: add a version to the proof with this name if there is one. */
  matchName?: string;
  wait?: boolean;
  waitMs?: number;
  chunk?: number;
}

export interface UploadResult {
  proofId: string;
  versionId: string;
  versionNumber: number;
  duplicateOf: number | null;
  url: string;
  renderStatus: string | null;
}

export async function listProofs(r: Remote, projectId: string) {
  const res = await call(r, 'GET', `/api/v1/projects/${encodeURIComponent(projectId)}/proofs`);
  return (await json<{ items: Proof[] }>(res, 'Listing proofs')).items;
}

export async function upload(r: Remote, o: UploadOptions): Promise<UploadResult> {
  const log = r.log ?? (() => {});
  const size = (await stat(o.file).catch(() => null))?.size;
  if (size === undefined) throw new RemoteError(`Can’t read ${o.file}.`);
  if (size === 0) throw new RemoteError(`${o.file} is empty.`);
  if (!o.projectId && !o.proofId)
    throw new RemoteError(
      'Say where it goes: --project ID (new proof) or --proof ID (new version).',
    );

  let proofId = o.proofId;
  if (!proofId && o.matchName) {
    const hit = (await listProofs(r, o.projectId!)).find(
      (p) => p.name.toLowerCase() === o.matchName!.toLowerCase(),
    );
    if (hit) {
      proofId = hit.id;
      log(`Adding a version to “${hit.name}” (${hit.id}).`);
    }
  }

  const filename = path.basename(o.file);
  const created = await call(r, 'POST', '/api/v1/uploads', {
    headers: {
      ...TUS,
      'upload-length': String(size),
      'upload-metadata': metaHeader({
        filename,
        ...(proofId ? { proofId } : { projectId: o.projectId, folderId: o.folderId }),
        note: o.note,
      }),
    },
  });
  if (created.status !== 201) await json(created, 'Starting the upload');
  const location = created.headers.get('location');
  if (!location) throw new RemoteError('The server didn’t say where to send the file.');

  const chunk = o.chunk ?? CHUNK;
  const fh = await open(o.file, 'r');
  try {
    let offset = 0;
    let failures = 0;
    while (offset < size) {
      const n = Math.min(chunk, size - offset);
      const buf = Buffer.alloc(n);
      await fh.read(buf, 0, n, offset);
      let res: Response | null = null;
      try {
        res = await call(r, 'PATCH', location, {
          headers: {
            ...TUS,
            'upload-offset': String(offset),
            'content-type': 'application/offset+octet-stream',
          },
          body: buf,
        });
      } catch (err) {
        if (++failures > 5) throw new RemoteError(`Upload interrupted: ${(err as Error).message}`);
      }
      if (res?.status === 204) {
        offset = Number(res.headers.get('upload-offset') ?? offset + n);
        failures = 0;
        log(`Sent ${Math.round((offset / size) * 100)}%`);
        continue;
      }
      if (res && res.status !== 409 && res.status < 500) await json(res, 'Sending the file');
      if (res && ++failures > 5) await json(res, 'Sending the file');
      // Ask where the server is and resume from there (tus).
      await new Promise((ok) => setTimeout(ok, Math.min(30_000, 500 * 2 ** failures)));
      const head = await call(r, 'HEAD', location, { headers: TUS });
      offset = Number(head.headers.get('upload-offset') ?? offset);
    }
  } finally {
    await fh.close();
  }

  const st = await json<UploadStatus>(await call(r, 'GET', location), 'Checking the upload');
  if (st.status !== 'done' || !st.proofId || !st.versionId)
    throw new RemoteError(st.error?.message ?? 'The server didn’t accept the file.');

  // A new proof is named after the file; with --match-name, name it so the next build matches.
  if (!proofId && o.matchName) {
    const res = await call(r, 'PATCH', `/api/v1/proofs/${st.proofId}`, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: o.matchName.slice(0, 120) }),
    });
    await json(res, 'Naming the new proof');
  }

  let renderStatus: string | null = null;
  if (o.wait) {
    const deadline = Date.now() + (o.waitMs ?? 15 * 60_000);
    for (;;) {
      const v = await json<Version>(
        await call(r, 'GET', `/api/v1/versions/${st.versionId}`),
        'Checking the preview',
      );
      renderStatus = v.renderStatus;
      if (v.renderStatus === 'ready' || v.renderStatus === 'failed') break;
      if (Date.now() > deadline) break;
      await new Promise((ok) => setTimeout(ok, 2000));
    }
  }
  return {
    proofId: st.proofId,
    versionId: st.versionId,
    versionNumber: st.versionNumber ?? 1,
    duplicateOf: st.duplicateOf,
    url: `${r.url}/proofs/${st.proofId}`,
    renderStatus,
  };
}
