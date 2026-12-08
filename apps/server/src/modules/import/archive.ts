// SPDX-License-Identifier: AGPL-3.0-only
// Archive import (PRD M-1): a .zip, or a folder on the server (admins, from the CLI), becomes
// projects, folders and proofs. Top-level folders become projects, deeper folders become
// folders, and files whose names differ only by a version suffix (`_v2`, `-r3`, `_002`) become
// versions of one proof. The patterns are editable in the preview. Files at the top level go into
// a project named after the archive. A single wrapping folder (a zipped folder) is skipped in a
// .zip; a server folder's own subfolders are always the projects.
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { DEFAULT_VERSION_PATTERNS } from '@opensuite/proof-shared';
import {
  isClutter,
  openZip,
  safeEntryPath,
  type ZipLimits,
  type ZipReader,
} from '../../lib/zip.js';
import type { Source, SrcFolder, SrcModel, SrcProject, SrcProof } from './model.js';

export interface ArchiveFile {
  /** `/`-separated path inside the archive or folder. */
  path: string;
  size: number;
  /** Where to read it (the original path, before a wrapping folder is removed). */
  ref?: string;
}

const stem = (name: string) => name.replace(/\.[a-z0-9]{1,8}$/i, '');

/** Compile grouping patterns; each needs `name` and `n` groups. Bad ones are reported. */
export function compilePatterns(patterns: readonly string[]) {
  const ok: RegExp[] = [];
  const bad: string[] = [];
  for (const p of patterns) {
    try {
      const re = new RegExp(p, 'i');
      if (!/\(\?<name>/.test(p) || !/\(\?<n>/.test(p)) bad.push(p);
      else ok.push(re);
    } catch {
      bad.push(p);
    }
  }
  return { ok, bad };
}

/** Name and version number of a file, by the first pattern that matches its name (sans extension). */
export function versionOf(fileName: string, patterns: RegExp[]) {
  const base = stem(fileName);
  for (const re of patterns) {
    const m = re.exec(base);
    const name = m?.groups?.name?.trim();
    const n = m?.groups?.n;
    if (name && n) return { name, number: Number(n) };
  }
  return { name: base, number: null as number | null };
}

/** Group one folder's files into proofs with ordered versions. */
export function groupVersions(files: ArchiveFile[], patterns: RegExp[]) {
  const groups = new Map<
    string,
    { name: string; files: Array<ArchiveFile & { n: number | null }> }
  >();
  for (const f of files) {
    const v = versionOf(path.posix.basename(f.path), patterns);
    const key = v.name.toLowerCase();
    const g = groups.get(key) ?? { name: v.name, files: [] };
    g.files.push({ ...f, n: v.number });
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({
    name: g.name,
    // Numbered versions in order; unnumbered ones first (the original), then by name.
    files: g.files.sort((a, b) =>
      a.n === b.n ? a.path.localeCompare(b.path) : (a.n ?? -1) - (b.n ?? -1),
    ),
  }));
}

/** Build the neutral model from a list of files. */
export function modelFromFiles(
  archiveName: string,
  files: ArchiveFile[],
  patterns: readonly string[],
  refused: Array<{ name: string; reason: string }> = [],
  unwrap = true,
): SrcModel {
  const compiled = compilePatterns(patterns);
  let list = files.filter((f) => !isClutter(f.path)).map((f) => ({ ...f, ref: f.ref ?? f.path }));
  // A zipped folder: everything under one top-level folder that itself has folders.
  const tops = new Set(list.map((f) => f.path.split('/')[0]));
  if (unwrap && tops.size === 1 && list.every((f) => f.path.includes('/'))) {
    const only = [...tops][0]!;
    const inner = list.map((f) => f.path.slice(only.length + 1));
    if (inner.some((p) => p.includes('/'))) {
      list = list.map((f, i) => ({ ...f, path: inner[i]! }));
      archiveName = only;
    }
  }
  const projects = new Map<string, SrcProject>();
  const projectFor = (key: string, name: string) => {
    let p = projects.get(key);
    if (!p) {
      p = { id: key, name, path: key === '' ? '' : key, folders: [], proofs: [] };
      projects.set(key, p);
    }
    return p;
  };
  // Files by their folder.
  const byDir = new Map<string, ArchiveFile[]>();
  for (const f of list) {
    const dir = path.posix.dirname(f.path);
    const arr = byDir.get(dir) ?? [];
    arr.push(f);
    byDir.set(dir, arr);
  }
  for (const [dir, dirFiles] of [...byDir.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const parts = dir === '.' ? [] : dir.split('/');
    const project = parts.length
      ? projectFor(parts[0]!, parts[0]!)
      : projectFor('', archiveName.replace(/\.zip$/i, '') || 'Imported files');
    // Folders inside the project, created along the path.
    let parent: string | undefined;
    for (let i = 1; i < parts.length; i++) {
      const id = parts.slice(0, i + 1).join('/');
      if (!project.folders.some((f) => f.id === id)) {
        const folder: SrcFolder = { id, name: parts[i]!, ...(parent ? { parentId: parent } : {}) };
        project.folders.push(folder);
      }
      parent = id;
    }
    for (const g of groupVersions(dirFiles, compiled.ok)) {
      const proof: SrcProof = {
        id: `${dir}/${g.name.toLowerCase()}`,
        name: g.name,
        ...(parent ? { folderId: parent } : {}),
        versions: g.files.map((f, i) => ({
          id: f.ref ?? f.path,
          number: i + 1,
          file: { name: path.posix.basename(f.path), size: f.size, ref: f.ref ?? f.path },
          threads: [],
          decisions: [],
        })),
      };
      project.proofs.push(proof);
    }
  }
  const unconvertible: SrcModel['unconvertible'] = [];
  const reasons = new Map<string, number>();
  for (const r of refused) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) unconvertible.push({ what: 'files', reason, count });
  return {
    source: 'archive',
    people: [],
    projects: [...projects.values()].filter((p) => p.proofs.length),
    unconvertible,
    warnings: compiled.bad.length
      ? [
          `These grouping patterns were ignored (they need (?<name>…) and (?<n>…) groups): ${compiled.bad.join(', ')}`,
        ]
      : [],
  };
}

/** A .zip file as a source. */
export function zipSource(
  file: string,
  archiveName: string,
  patterns: readonly string[] = DEFAULT_VERSION_PATTERNS,
  limits?: ZipLimits,
): Source {
  let zip: ZipReader | null = null;
  const open = () => (zip ??= openZip(file, limits));
  return {
    kind: 'archive',
    async read() {
      const z = open();
      return modelFromFiles(
        archiveName,
        z.entries.map((e) => ({ path: e.name, size: e.size })),
        patterns,
        z.refused,
      );
    },
    async open(ref: string): Promise<Readable> {
      const e = open().entries.find((x) => x.name === ref);
      if (!e) throw new Error('not in the archive');
      return e.stream();
    },
    close() {
      zip?.close();
      zip = null;
    },
  };
}

/** A folder on the server as a source (admin CLI only). Symbolic links are not followed. */
export function folderSource(
  root: string,
  patterns: readonly string[] = DEFAULT_VERSION_PATTERNS,
): Source {
  const base = path.resolve(root);
  return {
    kind: 'archive',
    async read() {
      const files: ArchiveFile[] = [];
      const walk = async (dir: string) => {
        for (const d of await readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, d.name);
          if (d.isDirectory()) await walk(full);
          else if (d.isFile())
            files.push({
              path: path.relative(base, full).split(path.sep).join('/'),
              size: (await stat(full)).size,
            });
        }
      };
      await walk(base);
      // The folder given is the root already: its own folders are the projects.
      return modelFromFiles(path.basename(base), files, patterns, [], false);
    },
    async open(ref: string) {
      const rel = safeEntryPath(ref);
      if (!rel) throw new Error('unsafe path');
      return createReadStream(path.join(base, rel));
    },
  };
}
