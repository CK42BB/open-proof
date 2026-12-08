// SPDX-License-Identifier: AGPL-3.0-only
// The neutral model every import source converts into (PRD §9, skill proof-importers §1), in the
// shape Chat's migration model established: sources only read and convert, the engine
// (engine.ts) does all the writing, so every source gets the same preview, report and undo.
//
// The model is plain data (stored as JSON between preview and run). File bytes stay at the
// source: a version names its file by `ref`, and the source opens it when the run needs it
// (vendor download links expire, so they're fetched at that moment).
import type { Readable } from 'node:stream';
import type { Decision, ImportSource as SourceKind, Shape } from '@opensuite/proof-shared';

export interface SrcPerson {
  /** Stable key: the vendor's person id, or the email when that's all there is. */
  key: string;
  email?: string;
  name: string;
  /** A member of the customer's own team in the source (not an outside reviewer). */
  internal: boolean;
}

export interface SrcFolder {
  id: string;
  name: string;
  parentId?: string;
}

export interface SrcComment {
  id: string;
  authorKey?: string;
  /** Shown when the author isn't a known person. */
  authorName?: string;
  body: string;
  createdAt: string;
}

export interface SrcThread {
  id: string;
  authorKey?: string;
  authorName?: string;
  createdAt: string;
  resolved: boolean;
  visibility: 'everyone' | 'internal';
  /** 0-based page. */
  page: number;
  /**
   * Where the comment points, when the source says. `normalized` is 0–1 of the page or frame;
   * anything else is converted by the engine or kept as an approximate pin with the raw value.
   */
  anchor?: { x: number; y: number; units: 'normalized' | 'unknown'; raw?: string };
  /** A drawing the source converted to normalized geometry. */
  shape?: Shape;
  /** The source had a drawing we couldn't convert (a footer says so on the comment). */
  drawingDropped?: boolean;
  frames?: { start: number; end: number | null };
  ms?: { start: number; end: number | null };
  /** The first comment opens the thread; the rest are replies. */
  comments: SrcComment[];
}

export interface SrcDecision {
  personKey: string;
  decision: Decision;
  createdAt: string;
  note?: string;
  /** The source's stage name, when it has stages. */
  stageName?: string;
}

export interface SrcVersion {
  id: string;
  number: number;
  createdAt?: string;
  uploaderKey?: string;
  note?: string;
  file: { name: string; size?: number; mime?: string; ref: string };
  threads: SrcThread[];
  decisions: SrcDecision[];
}

export interface SrcProof {
  id: string;
  name: string;
  folderId?: string;
  versions: SrcVersion[];
}

export interface SrcProject {
  id: string;
  name: string;
  /** Archive imports: the folder this project came from. */
  path?: string;
  description?: string;
  folders: SrcFolder[];
  proofs: SrcProof[];
}

export interface SrcModel {
  source: SourceKind;
  people: SrcPerson[];
  projects: SrcProject[];
  /** Things the source has that won't come across, counted, with the reason. */
  unconvertible: Array<{ what: string; reason: string; count: number }>;
  warnings: string[];
}

export type ReadProgress = (p: { done: number; total: number; current: string | null }) => void;

/** What every source implements. Sources never write to the database. */
export interface Source {
  kind: SourceKind;
  /** Read everything except file bytes. */
  read(onProgress: ReadProgress): Promise<SrcModel>;
  /** The bytes of a file named by `ref`. */
  open(ref: string): Promise<Readable>;
  close?(): Promise<void> | void;
}

/** Counts per project, for the preview and the report. */
export function countProject(p: SrcProject) {
  let versions = 0;
  let threads = 0;
  let comments = 0;
  let decisions = 0;
  let bytes = 0;
  for (const pr of p.proofs)
    for (const v of pr.versions) {
      versions++;
      bytes += v.file.size ?? 0;
      threads += v.threads.length;
      for (const t of v.threads) comments += t.comments.length;
      decisions += v.decisions.length;
    }
  return {
    folders: p.folders.length,
    proofs: p.proofs.length,
    versions,
    threads,
    comments,
    decisions,
    bytes,
  };
}
