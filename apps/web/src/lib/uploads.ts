// SPDX-License-Identifier: AGPL-3.0-only
// Resumable uploads (tus). Each file becomes a proof, or a new version of an existing proof.
// Uploads pause and resume, retry through network drops, and survive a page reload when the
// same file is chosen again (tus fingerprints in local storage).
import { create } from 'zustand';
import { Upload, type DetailedError } from 'tus-js-client';
import { product } from '@opensuite/brand';
import type { UploadStatus } from '@opensuite/proof-shared';
import { api } from './api';
import { deriveAfterUpload } from './media/derive';
import { t } from './i18n';
import { toast } from './store';

export type UploadTarget =
  { projectId: string; folderId?: string | null } | { proofId: string; note?: string };

export interface UploadItem {
  key: number;
  name: string;
  size: number;
  sent: number;
  status: 'uploading' | 'paused' | 'finishing' | 'done' | 'failed';
  error: string | null;
  result: UploadStatus | null;
  target: UploadTarget;
}

interface UploadsState {
  items: UploadItem[];
  add(files: File[], target: UploadTarget): void;
  pause(key: number): void;
  resume(key: number): void;
  cancel(key: number): void;
  clearFinished(): void;
}

/** Accepted extensions; the server checks the actual bytes again. */
export const ACCEPT =
  '.jpg,.jpeg,.png,.webp,.gif,.tif,.tiff,.avif,.svg,.pdf,.ai,.psd,.psb,' +
  '.mp4,.m4v,.mov,.webm,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac';

const CHUNK = 64 * 1024 * 1024;
const live = new Map<number, Upload>();
const sources = new Map<number, File>();
let seq = 0;

type Listener = (item: UploadItem) => void;
const finished = new Set<Listener>();
/** Called when an upload finishes (the viewer uses it to switch to a new version). */
export function onUploadDone(fn: Listener) {
  finished.add(fn);
  return () => void finished.delete(fn);
}

function messageOf(err: Error | DetailedError) {
  const res = (err as DetailedError).originalResponse;
  if (res) {
    try {
      const body = JSON.parse(res.getBody()) as { message?: string };
      if (body.message) return body.message;
    } catch {
      /* not JSON */
    }
    if (res.getStatus() === 413) return t('This file is larger than this server allows.');
  }
  return t('The upload stopped. Check your connection, then resume it.');
}

export const useUploads = create<UploadsState>((set, get) => {
  const patch = (key: number, p: Partial<UploadItem>) =>
    set((s) => ({ items: s.items.map((i) => (i.key === key ? { ...i, ...p } : i)) }));

  function start(key: number, file: File, target: UploadTarget) {
    const metadata: Record<string, string> = { filename: file.name };
    if ('proofId' in target) {
      metadata.proofId = target.proofId;
      if (target.note) metadata.note = target.note;
    } else {
      metadata.projectId = target.projectId;
      if (target.folderId) metadata.folderId = target.folderId;
    }
    const upload = new Upload(file, {
      endpoint: '/api/v1/uploads',
      chunkSize: CHUNK,
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000],
      metadata,
      headers: { [product.csrfHeader]: '1' },
      removeFingerprintOnSuccess: true,
      onShouldRetry: (err) => {
        const status = (err as DetailedError).originalResponse?.getStatus() ?? 0;
        return status === 0 || status === 409 || status === 423 || status >= 500;
      },
      onProgress: (sent) => patch(key, { sent }),
      onSuccess: async () => {
        live.delete(key);
        patch(key, { status: 'finishing', sent: file.size });
        try {
          const result = await api.get<UploadStatus>(upload.url!.replace(/^.*\/api\/v1/, ''));
          patch(key, { status: 'done', result });
          if (result.duplicateOf)
            toast(
              t('{name} is identical to version {n}. It was added anyway.', {
                name: file.name,
                n: result.duplicateOf,
              }),
            );
          // Video and audio: this browser prepares the previews (ADR 0008).
          if (
            result.versionId &&
            /\.(mp4|m4v|mov|webm|mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.test(file.name)
          )
            void deriveAfterUpload(result.versionId);
          const item = get().items.find((i) => i.key === key);
          if (item) for (const fn of finished) fn(item);
        } catch {
          patch(key, { status: 'done' });
        }
      },
      onError: (err) => {
        live.delete(key);
        patch(key, { status: 'failed', error: messageOf(err) });
      },
    });
    live.set(key, upload);
    void upload.findPreviousUploads().then((prev) => {
      if (prev[0]) upload.resumeFromPreviousUpload(prev[0]);
      upload.start();
    });
  }

  return {
    items: [],
    add(files, target) {
      const added: UploadItem[] = [];
      for (const file of files) {
        const key = ++seq;
        added.push({
          key,
          name: file.name,
          size: file.size,
          sent: 0,
          status: 'uploading',
          error: null,
          result: null,
          target,
        });
        sources.set(key, file);
      }
      set((s) => ({ items: [...s.items, ...added] }));
      for (const item of added) start(item.key, sources.get(item.key)!, target);
    },
    pause(key) {
      void live.get(key)?.abort();
      patch(key, { status: 'paused' });
    },
    resume(key) {
      const item = get().items.find((i) => i.key === key);
      const file = sources.get(key);
      if (!item || !file) return;
      patch(key, { status: 'uploading', error: null });
      const existing = live.get(key);
      if (existing) existing.start();
      else start(key, file, item.target);
    },
    cancel(key) {
      const u = live.get(key);
      live.delete(key);
      sources.delete(key);
      if (u) void u.abort(true).catch(() => {});
      set((s) => ({ items: s.items.filter((i) => i.key !== key) }));
    },
    clearFinished() {
      set((s) => ({ items: s.items.filter((i) => i.status !== 'done') }));
    },
  };
});
