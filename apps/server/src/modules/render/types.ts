// SPDX-License-Identifier: AGPL-3.0-only
// Shared types for the render pipeline: the job a worker receives, what it sends back,
// and typed, actionable errors (PRD §8.6, ADR 0007).
import type { MediaInfo, RenderErrorCode, Size } from '@opensuite/proof-shared';
import type { Format, RendererKind } from './sniff.js';

export interface Limits {
  maxInputMp: number;
  maxPdfPages: number;
}

/** Everything a worker gets. No database handle, no secrets, no network configuration. */
export interface WorkerJob {
  renderer: RendererKind;
  format: Format;
  /** Absolute path of the source file (read-only to the worker). */
  src: string;
  /** Empty directory the worker writes renditions into; the parent stores them. */
  outDir: string;
  limits: Limits;
  /** Media jobs only, when an admin configured ffmpeg (ADR 0008). */
  ffmpeg?: { ffmpeg: string; ffprobe: string; alwaysProxy: boolean };
}

export type OutKind =
  | 'preview'
  | 'thumb'
  | 'tiles'
  | 'text_layer'
  // Media (M3). Paths sit under `m/`: m/poster.webp, m/sprite-<n>.webp, m/peaks.json, m/proxy.webm.
  | 'poster'
  | 'sprite'
  | 'peaks'
  | 'proxy';

export interface OutFile {
  kind: OutKind;
  page: number;
  /** Path relative to outDir. For tiles, the .dzi file (its _files directory sits beside it). */
  path: string;
  mime: string;
  width?: number;
  height?: number;
  /** Stored in the rendition's meta_json. Sprites: {cols, rows, count, tileW, tileH, first, intervalMs}. */
  meta?: Record<string, unknown>;
}

export interface Warning {
  code: RenderErrorCode;
  detail: Record<string, unknown>;
}

export interface RenderMeta {
  pageCount: number;
  width: number | null;
  height: number | null;
  colorMode: string | null;
  iccProfileName: string | null;
  dpi: number | null;
  bitDepth: number | null;
  pageSizes: Size[];
  warnings: Warning[];
  /** Video and audio only. */
  media?: MediaInfo | null;
}

export interface RenderOutput {
  meta: RenderMeta;
  files: OutFile[];
}

export type WorkerMessage =
  | { type: 'progress'; progress: number; stage: string }
  | { type: 'rss'; rss: number }
  | { type: 'done'; output: RenderOutput }
  | { type: 'error'; code: RenderErrorCode; detail: Record<string, unknown> };

export class RenderError extends Error {
  constructor(
    public code: RenderErrorCode,
    public detail: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** Failures worth one more attempt; format problems are final. */
export const TRANSIENT: ReadonlySet<RenderErrorCode> = new Set(['timeout', 'crashed']);

export type Progress = (progress: number, stage: string) => void;
