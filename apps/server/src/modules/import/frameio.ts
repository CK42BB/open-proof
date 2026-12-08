// SPDX-License-Identifier: AGPL-3.0-only
// Source: Frame.io V4 public API — https://developer.frame.io/platform/v4/docs (OpenAPI at
// https://developer.frame.io/openapi/api-reference.json) — verified 2026-12-08 against API version v4.
// Uses the customer's own credentials. No undocumented endpoints. Respects documented rate limits.
//
// Credentials: an access token (and optionally a refresh token with the client id and secret)
// from the customer's own Adobe Developer Console OAuth credential; renewed at Adobe IMS
// (https://ims-na1.adobelogin.com/ims/token/v3) when it expires. We never ship a client id.
// No Adobe SDK is used or bundled: plain HTTPS calls only.
//
// What we read, as documented:
//  - GET /v4/accounts, /v4/accounts/{a}/workspaces, /v4/accounts/{a}/workspaces/{w}/projects;
//    cursor pages (`links.next` carries only `after`, so we add page_size again each time).
//  - GET /v4/accounts/{a}/folders/{f}/children: items of type file, folder or version_stack.
//  - GET /v4/accounts/{a}/version_stacks/{vs}/children?sort=created_at_asc: a stack's files.
//  - GET /v4/accounts/{a}/files/{id}/comments?include=owner,replies: `text`, `owner`,
//    `created_at`, `completed_at`, `timestamp` (the frame the comment is on, counted from 1),
//    `duration` (frames), `page` (from 1, documents), `anchor{x,y}` (0–1, sent as strings) and
//    `annotation` (a drawing whose format isn't documented: kept as "(drawing not imported)").
//  - GET /v4/accounts/{a}/files/{id}?include=media_links.original: a signed download link,
//    valid up to 24 hours, fetched just before each download.
// Rate limits (per user): 100 a minute for listing and comments, 10 a second for file reads.
// We stay at 90 a minute and 8 a second. Frame.io V4 has no documented approval statuses, so
// there are no decisions to import.
import type { Readable } from 'node:stream';
import type {
  Source,
  SrcFolder,
  SrcModel,
  SrcPerson,
  SrcProject,
  SrcThread,
  SrcVersion,
} from './model.js';
import { VendorClient, VendorError, type ClientDeps } from './http.js';

export const FRAMEIO_API = 'https://api.frame.io';
export const ADOBE_IMS_TOKEN = 'https://ims-na1.adobelogin.com/ims/token/v3';
/** API, Adobe IMS, and the file hosts its signed links point at. */
export const FRAMEIO_HOSTS = [
  'api.frame.io',
  'ims-na1.adobelogin.com',
  '*.frame.io',
  '*.amazonaws.com',
];

export interface FrameioCredential {
  accessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
}

interface Page<T> {
  data: T[];
  links?: { next?: string | null };
}
interface FPerson {
  id?: string;
  name?: string;
  email?: string;
}
interface FItem {
  id: string;
  type: 'file' | 'folder' | 'version_stack';
  name: string;
  file_size?: number;
  media_type?: string | null;
  created_at?: string;
  creator?: FPerson;
}
interface FComment {
  id: string;
  text?: string;
  created_at?: string;
  completed_at?: string | null;
  timestamp?: number | string | null;
  duration?: number | null;
  page?: number | null;
  anchor?: { x: string | number; y: string | number } | null;
  annotation?: string | null;
  owner?: FPerson;
  replies?: FComment[];
}

const LIST = 'list';
const PAGE = 100;

export function frameioSource(
  cred: FrameioCredential,
  deps: ClientDeps = {},
  onRenewed?: (c: FrameioCredential) => void | Promise<void>,
): Source {
  const http = new VendorClient({
    hosts: FRAMEIO_HOSTS,
    ...deps,
    limits: {
      [LIST]: [90, 60_000],
      file: [8, 1000],
      default: [90, 60_000],
      download: [60, 60_000],
    },
  });
  let token = cred.accessToken;

  async function renew() {
    if (!cred.refreshToken || !cred.clientId || !cred.clientSecret) return false;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: cred.refreshToken,
    }).toString();
    const r = await http.json<{ access_token?: string; refresh_token?: string }>(ADOBE_IMS_TOKEN, {
      method: 'POST',
      family: 'auth',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${Buffer.from(`${cred.clientId}:${cred.clientSecret}`).toString('base64')}`,
      },
      body,
    });
    if (!r.access_token) return false;
    token = r.access_token;
    if (r.refresh_token) cred.refreshToken = r.refresh_token;
    await onRenewed?.({ ...cred, accessToken: token });
    return true;
  }

  async function get<T>(path: string, family = LIST): Promise<T> {
    const url = path.startsWith('http') ? path : `${FRAMEIO_API}${path}`;
    try {
      return await http.json<T>(url, { headers: { authorization: `Bearer ${token}` }, family });
    } catch (err) {
      if (err instanceof VendorError && err.status === 401 && (await renew()))
        return http.json<T>(url, { headers: { authorization: `Bearer ${token}` }, family });
      throw err;
    }
  }

  /** Every item of a cursor-paged list. */
  async function all<T>(path: string, extra = ''): Promise<T[]> {
    const out: T[] = [];
    const sep = path.includes('?') ? '&' : '?';
    let next: string | null = `${path}${sep}page_size=${PAGE}${extra}`;
    for (let guard = 0; next && guard < 100_000; guard++) {
      const page: Page<T> = await get<Page<T>>(next);
      out.push(...(page.data ?? []));
      const n = page.links?.next;
      // `next` keeps only the cursor: add the page size and options back.
      next = n ? `${n}${n.includes('?') ? '&' : '?'}page_size=${PAGE}${extra}` : null;
    }
    return out;
  }

  return {
    kind: 'frameio',
    async read(onProgress) {
      const people = new Map<string, SrcPerson>();
      const person = (p?: FPerson) => {
        const key = p?.id || p?.email?.toLowerCase();
        if (!key) return undefined;
        if (!people.has(key))
          people.set(key, {
            key,
            ...(p?.email ? { email: p.email.toLowerCase() } : {}),
            name: p?.name || p?.email || 'Unknown person',
            internal: false,
          });
        return key;
      };
      const projects: SrcProject[] = [];
      let drawings = 0;
      let done = 0;
      const accounts = await all<{ id: string; display_name?: string }>('/v4/accounts');
      for (const a of accounts) {
        const workspaces = await all<{ id: string; name: string }>(
          `/v4/accounts/${a.id}/workspaces`,
        );
        for (const w of workspaces) {
          const ps = await all<{
            id: string;
            name: string;
            root_folder_id: string;
            description?: string | null;
          }>(`/v4/accounts/${a.id}/workspaces/${w.id}/projects`);
          for (const p of ps) {
            onProgress({ done: ++done, total: done, current: p.name });
            const project: SrcProject = {
              id: `${a.id}/${p.id}`,
              name: p.name,
              description: [p.description, `Workspace: ${w.name}`].filter(Boolean).join('\n'),
              folders: [],
              proofs: [],
            };
            const comments = async (fileId: string): Promise<SrcThread[]> => {
              const list = await all<FComment>(
                `/v4/accounts/${a.id}/files/${fileId}/comments?include=owner,replies`,
              );
              return list.map((c) => {
                const author = person(c.owner);
                const ts = typeof c.timestamp === 'number' ? c.timestamp : null;
                if (c.annotation) drawings++;
                const x = c.anchor ? Number(c.anchor.x) : NaN;
                const y = c.anchor ? Number(c.anchor.y) : NaN;
                return {
                  id: c.id,
                  ...(author ? { authorKey: author } : { authorName: 'Unknown person' }),
                  createdAt: c.created_at ?? new Date(0).toISOString(),
                  resolved: !!c.completed_at,
                  visibility: 'everyone' as const,
                  page: Math.max(0, (c.page ?? 1) - 1),
                  ...(Number.isFinite(x) && Number.isFinite(y)
                    ? { anchor: { x, y, units: 'normalized' as const } }
                    : {}),
                  ...(c.annotation ? { drawingDropped: true } : {}),
                  // Frames counted from 1 → ours from 0 (skill proof-importers §2).
                  ...(ts !== null && ts >= 1
                    ? {
                        frames: { start: ts - 1, end: c.duration ? ts - 1 + c.duration - 1 : null },
                      }
                    : {}),
                  comments: [c, ...(c.replies ?? [])].map((r) => {
                    const k = person(r.owner);
                    return {
                      id: r.id,
                      ...(k ? { authorKey: k } : { authorName: 'Unknown person' }),
                      body: r.text ?? '',
                      createdAt: r.created_at ?? c.created_at ?? new Date(0).toISOString(),
                    };
                  }),
                };
              });
            };
            const version = async (f: FItem, n: number): Promise<SrcVersion> => {
              const creator = person(f.creator);
              return {
                id: f.id,
                number: n,
                ...(f.created_at ? { createdAt: f.created_at } : {}),
                ...(creator ? { uploaderKey: creator } : {}),
                file: {
                  name: f.name,
                  ...(f.file_size ? { size: f.file_size } : {}),
                  ...(f.media_type ? { mime: f.media_type } : {}),
                  ref: `${a.id}/${f.id}`,
                },
                threads: await comments(f.id),
                decisions: [],
              };
            };
            const walk = async (folderId: string, parent: string | undefined) => {
              const items = await all<FItem>(
                `/v4/accounts/${a.id}/folders/${folderId}/children`,
                '&include=creator',
              );
              for (const it of items) {
                if (it.type === 'folder') {
                  const f: SrcFolder = {
                    id: it.id,
                    name: it.name,
                    ...(parent ? { parentId: parent } : {}),
                  };
                  project.folders.push(f);
                  await walk(it.id, it.id);
                } else if (it.type === 'file') {
                  project.proofs.push({
                    id: it.id,
                    name: it.name.replace(/\.[a-z0-9]{1,8}$/i, ''),
                    ...(parent ? { folderId: parent } : {}),
                    versions: [await version(it, 1)],
                  });
                } else if (it.type === 'version_stack') {
                  const files = await all<FItem>(
                    `/v4/accounts/${a.id}/version_stacks/${it.id}/children?sort=created_at_asc`,
                    '&include=creator',
                  );
                  const versions: SrcVersion[] = [];
                  for (const [i, f] of files.entries()) versions.push(await version(f, i + 1));
                  if (versions.length)
                    project.proofs.push({
                      id: it.id,
                      name: it.name,
                      ...(parent ? { folderId: parent } : {}),
                      versions,
                    });
                }
              }
            };
            await walk(p.root_folder_id, undefined);
            if (project.proofs.length) projects.push(project);
          }
        }
      }
      const unconvertible: SrcModel['unconvertible'] = [];
      if (drawings)
        unconvertible.push({
          what: 'drawings on comments',
          reason:
            'their format isn’t documented; the comment keeps its pin and says “(drawing not imported)”',
          count: drawings,
        });
      return {
        source: 'frameio',
        people: [...people.values()],
        projects,
        unconvertible,
        warnings: [],
      };
    },
    async open(ref: string): Promise<Readable> {
      const [account, file] = ref.split('/');
      const r = await get<{
        data: { media_links?: { original?: { download_url?: string | null } | null } };
      }>(`/v4/accounts/${account}/files/${file}?include=media_links.original`, 'file');
      const url = r.data.media_links?.original?.download_url;
      if (!url)
        throw new Error(
          'the source didn’t give a download link (downloads may be off for this file)',
        );
      // Signed link: no credential goes with it.
      return http.stream(url);
    },
  };
}
