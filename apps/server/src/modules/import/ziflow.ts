// SPDX-License-Identifier: AGPL-3.0-only
// Source: Ziflow public API — https://api-docs.ziflow.com (OpenAPI at
// https://api-docs.ziflow.com/data/openapi.json) — verified 2026-12-08 against API version v1.
// Uses the customer's own credentials. No undocumented endpoints. Respects documented rate limits.
//
// What we read, as documented:
//  - GET /proofs?page=&count= (page from 1, count ≤ 100; `{proofs, has_more}`). Each version of a
//    proof is its own proof object, linked by `versions[{version, version_id}]`; GET /proofs/{id}
//    reads one. `download_link` is a pre-signed link (valid about an hour), so it's fetched again
//    just before each download. It's null when downloads are off for that proof.
//  - GET /folders/{id}?include=this_folder (`folder_path` of folder ids). Folders exist on some
//    plans only; without them everything goes into one project.
//  - GET /proofs/{id}/comments?format=simple: top-level comments with nested `replies`; `private`,
//    `deleted`, `comment_resolve.type`, `location{page, start_time, end_time}` with times as
//    "HH:mm:ss.SSS", and `markers[]` drawings.
//  - `stages[].members[]` with `decision_status` and `decision_date` (current decisions only).
// Not documented, so handled conservatively: the units and reference size of marker coordinates
// (imported as an approximate pin, with the raw value in the report and "(drawing not imported)"
// on the comment), and whether `location.page` counts from 0 or 1 (read as from 1, as shown).
// Rate limit: 2,500 requests per 5 minutes per IP
// (https://help.ziflow.com/hc/en-us/articles/46361971776020-API-rate-limits, linked from the API's
// 429 description); we stay at 300 a minute.
import type { Readable } from 'node:stream';
import type { Decision } from '@opensuite/proof-shared';
import type { Source, SrcModel, SrcPerson, SrcProject, SrcThread, SrcVersion } from './model.js';
import { VendorClient, VendorError, type ClientDeps } from './http.js';

export const ZIFLOW_API = 'https://api.ziflow.io/v1';
/** The API host, and the file storage its pre-signed links point at (Amazon S3). */
export const ZIFLOW_HOSTS = ['api.ziflow.io', '*.amazonaws.com'];

interface ZPerson {
  id?: string;
  type?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
}
interface ZMember {
  id?: string;
  email?: string;
  contact?: ZPerson;
  decision_status?: string;
  decision_date?: string | null;
}
interface ZStage {
  id: string;
  name?: string;
  members?: ZMember[];
}
interface ZProof {
  id: string;
  name: string;
  created_at?: string;
  owner?: ZPerson;
  version?: number;
  versions?: Array<{ version: number; version_id: string }>;
  source_files?: Array<{ id?: string; type?: string; name?: string }>;
  folder?: { id: string; name: string; parent_folder_id?: string | null } | null;
  stages?: ZStage[];
  download_link?: string | null;
  archived?: boolean;
}
interface ZComment {
  id: string;
  parent_comment_id?: string | null;
  comment?: string;
  created_at?: string;
  reviewer?: { reviewer_id?: string; email?: string };
  location?: { page?: number; start_time?: string | null; end_time?: string | null };
  markers?: Array<{
    type?: string;
    start_point?: { x: number; y: number };
    end_point?: { x: number; y: number };
  }>;
  private?: boolean;
  deleted?: boolean;
  comment_resolve?: { type?: string } | null;
  replies?: ZComment[];
}
interface ZFolder {
  id: string;
  name: string;
  parent_folder_id?: string | null;
  folder_path?: string[];
}

const DECISIONS: Record<string, Decision> = {
  approved: 'approved',
  approved_with_changes: 'approved_with_changes',
  changes_required: 'changes_required',
  not_relevant: 'not_relevant',
};

/** "HH:mm:ss.SSS" → milliseconds. */
export function ziflowTimeToMs(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = /^(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(t.trim());
  if (!m) return null;
  return (
    ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 +
    Number((m[4] ?? '0').padEnd(3, '0'))
  );
}

const fullName = (p?: ZPerson) =>
  [p?.first_name, p?.last_name].filter(Boolean).join(' ').trim() || p?.email || 'Unknown person';

export function ziflowSource(apiKey: string, deps: ClientDeps = {}): Source {
  const http = new VendorClient({
    hosts: ZIFLOW_HOSTS,
    ...deps,
    limits: { default: [300, 60_000], download: [60, 60_000] },
  });
  const headers = { apikey: apiKey, accept: 'application/json' };
  const get = <T>(path: string) => http.json<T>(`${ZIFLOW_API}${path}`, { headers });

  return {
    kind: 'ziflow',
    async read(onProgress) {
      const listed: ZProof[] = [];
      for (let page = 1; page < 10_000; page++) {
        const r = await get<{ proofs?: ZProof[]; has_more?: boolean }>(
          `/proofs?page=${page}&count=100`,
        );
        listed.push(...(r.proofs ?? []));
        onProgress({ done: listed.length, total: listed.length, current: 'Listing proofs' });
        if (!r.has_more || !r.proofs?.length) break;
      }

      const people = new Map<string, SrcPerson>();
      const person = (p: { id?: string; email?: string; name?: string; internal?: boolean }) => {
        const key = p.id || p.email?.toLowerCase();
        if (!key) return undefined;
        const prev = people.get(key);
        people.set(key, {
          key,
          ...((p.email ?? prev?.email) ? { email: (p.email ?? prev!.email)!.toLowerCase() } : {}),
          name:
            p.name && p.name !== p.email
              ? p.name
              : (prev?.name ?? p.name ?? p.email ?? 'Unknown person'),
          internal: (prev?.internal ?? false) || !!p.internal,
        });
        return key;
      };

      // Folders → projects (top level) and folders (below). Plans without folders: one project.
      const folders = new Map<string, ZFolder | null>();
      const folder = async (id: string) => {
        if (folders.has(id)) return folders.get(id) ?? null;
        try {
          const r = await get<ZFolder[] | ZFolder>(
            `/folders/${encodeURIComponent(id)}?include=this_folder`,
          );
          const f = Array.isArray(r) ? r[0] : r;
          folders.set(id, f ?? null);
          return f ?? null;
        } catch (err) {
          if (err instanceof VendorError && (err.status === 403 || err.status === 404)) {
            folders.set(id, null);
            return null;
          }
          throw err;
        }
      };

      const projects = new Map<string, SrcProject>();
      const projectFor = (id: string, name: string) => {
        let p = projects.get(id);
        if (!p) projects.set(id, (p = { id, name, folders: [], proofs: [] }));
        return p;
      };
      let webProofs = 0;
      let noDownload = 0;
      let drawings = 0;

      const seen = new Set<string>();
      let done = 0;
      for (const lp of listed) {
        const family = lp.versions?.length
          ? lp.versions
          : [{ version: lp.version ?? 1, version_id: lp.id }];
        if (family.some((v) => seen.has(v.version_id))) continue;
        family.forEach((v) => seen.add(v.version_id));
        done++;
        onProgress({ done, total: listed.length, current: lp.name });
        if (lp.source_files?.some((f) => f.type && f.type !== 'file')) {
          webProofs++;
          continue;
        }

        // Where it goes.
        let project: SrcProject;
        let folderId: string | undefined;
        const f = lp.folder?.id ? await folder(lp.folder.id) : null;
        if (f) {
          const pathIds = f.folder_path?.length ? f.folder_path : [f.id];
          const chain: ZFolder[] = [];
          for (const id of pathIds) {
            const x = id === f.id ? f : await folder(id);
            if (x) chain.push(x);
          }
          const top = chain[0] ?? f;
          project = projectFor(`folder:${top.id}`, top.name);
          let parent: string | undefined;
          for (const x of chain.slice(1)) {
            if (!project.folders.some((y) => y.id === x.id))
              project.folders.push({
                id: x.id,
                name: x.name,
                ...(parent ? { parentId: parent } : {}),
              });
            parent = x.id;
          }
          folderId = parent;
        } else project = projectFor('ziflow', 'Proofs from Ziflow');

        const owner = person({
          id: lp.owner?.id,
          email: lp.owner?.email,
          name: fullName(lp.owner),
          internal: lp.owner?.type !== 'guest',
        });
        const versions: SrcVersion[] = [];
        for (const fv of [...family].sort((a, b) => a.version - b.version)) {
          const vp =
            fv.version_id === lp.id
              ? lp
              : await get<ZProof>(`/proofs/${encodeURIComponent(fv.version_id)}`);
          if (vp.download_link === null) {
            noDownload++;
            continue;
          }
          const comments = await get<ZComment[]>(
            `/proofs/${encodeURIComponent(vp.id)}/comments?format=simple`,
          );
          const threads: SrcThread[] = [];
          for (const c of comments ?? []) {
            if (c.deleted || c.parent_comment_id) continue;
            const author = person({
              id: c.reviewer?.reviewer_id,
              email: c.reviewer?.email,
              name: c.reviewer?.email,
            });
            const marker = c.markers?.[0];
            if (c.markers?.length) drawings++;
            const msStart = ziflowTimeToMs(c.location?.start_time);
            const msEnd = ziflowTimeToMs(c.location?.end_time);
            threads.push({
              id: c.id,
              ...(author ? { authorKey: author } : {}),
              createdAt: c.created_at ?? vp.created_at ?? new Date(0).toISOString(),
              resolved: c.comment_resolve?.type === 'resolved',
              visibility: c.private ? 'internal' : 'everyone',
              page: Math.max(0, (c.location?.page ?? 1) - 1),
              ...(marker?.start_point
                ? {
                    anchor: {
                      x: marker.start_point.x,
                      y: marker.start_point.y,
                      units: 'unknown' as const,
                      raw: `${marker.type ?? 'marker'} at ${marker.start_point.x}, ${marker.start_point.y}`,
                    },
                    drawingDropped: true,
                  }
                : {}),
              ...(msStart !== null ? { ms: { start: msStart, end: msEnd } } : {}),
              comments: [c, ...(c.replies ?? []).filter((r) => !r.deleted)].map((x) => {
                const k = person({
                  id: x.reviewer?.reviewer_id,
                  email: x.reviewer?.email,
                  name: x.reviewer?.email,
                });
                return {
                  id: x.id,
                  ...(k ? { authorKey: k } : {}),
                  body: x.comment ?? '',
                  createdAt: x.created_at ?? c.created_at ?? new Date(0).toISOString(),
                };
              }),
            });
          }
          const decisions = [];
          for (const st of vp.stages ?? [])
            for (const m of st.members ?? []) {
              const d = m.decision_status ? DECISIONS[m.decision_status] : undefined;
              const k = person({
                id: m.contact?.id ?? m.id,
                email: m.contact?.email ?? m.email,
                name: fullName(m.contact),
                internal: m.contact?.type === 'user',
              });
              if (!d || !k) continue;
              decisions.push({
                personKey: k,
                decision: d,
                createdAt: m.decision_date ?? vp.created_at ?? new Date(0).toISOString(),
                ...(st.name ? { stageName: st.name } : {}),
              });
            }
          const file = vp.source_files?.[0];
          versions.push({
            id: vp.id,
            number: fv.version,
            ...(vp.created_at ? { createdAt: vp.created_at } : {}),
            ...(owner ? { uploaderKey: owner } : {}),
            file: { name: file?.name ?? `${vp.name}`, ref: vp.id },
            threads,
            decisions,
          });
        }
        if (versions.length)
          project.proofs.push({
            id: lp.id,
            name: lp.name,
            ...(folderId ? { folderId } : {}),
            versions,
          });
      }

      const unconvertible: SrcModel['unconvertible'] = [];
      if (webProofs)
        unconvertible.push({
          what: 'website proofs',
          reason: 'only files can be imported',
          count: webProofs,
        });
      if (noDownload)
        unconvertible.push({
          what: 'versions',
          reason: 'downloading the original is turned off for them in the source',
          count: noDownload,
        });
      if (drawings)
        unconvertible.push({
          what: 'drawings on comments',
          reason: 'the source doesn’t document their coordinates; each becomes an approximate pin',
          count: drawings,
        });
      return {
        source: 'ziflow',
        people: [...people.values()],
        projects: [...projects.values()],
        unconvertible,
        warnings: [...folders.values()].some((f) => f === null)
          ? [
              'Some folders couldn’t be read (folders depend on the source plan), so their proofs are in one project.',
            ]
          : [],
      };
    },
    async open(ref: string): Promise<Readable> {
      // Pre-signed links expire after about an hour: ask for a fresh one now.
      const p = await get<ZProof>(`/proofs/${encodeURIComponent(ref)}`);
      if (!p.download_link) throw new Error('downloading the original is turned off in the source');
      return http.stream(p.download_link);
    },
  };
}
