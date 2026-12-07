// SPDX-License-Identifier: AGPL-3.0-only
// Blob storage: local disk by default, any S3-compatible service optionally.
// Ported from Chat apps/server/src/modules/files/storage.ts @ 6faa2f5. Proof additions:
// putFile (move a finished local file in), stat (for HTTP range requests) and deletePrefix
// (renditions are a cache that's replaced on re-render), list (backup walks every object).
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Config } from '../../config.js';

export interface Storage {
  kind: 'local' | 's3';
  put(key: string, data: Readable, size: number, mime: string): Promise<void>;
  /** Store a local file under `key`. With `move`, the source file may be consumed. */
  putFile(key: string, file: string, mime: string, opts?: { move?: boolean }): Promise<void>;
  get(key: string, range?: { start: number; end: number }): Promise<Readable>;
  stat(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
  /** Every key that starts with `prefix` ('' for all), in no particular order. */
  list(prefix: string): AsyncIterable<string>;
  /** Local file path if available (render workers read sources in place). */
  localPath?(key: string): string;
}

class LocalStorage implements Storage {
  kind = 'local' as const;
  constructor(private root: string) {}

  localPath(key: string) {
    // Keys are generated server-side, but guard against traversal anyway.
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid storage key');
    return p;
  }

  async put(key: string, data: Readable) {
    const p = this.localPath(key);
    await mkdir(path.dirname(p), { recursive: true });
    try {
      await pipeline(data, createWriteStream(p, { flags: 'wx' }));
    } catch (err) {
      await rm(p, { force: true });
      throw err;
    }
  }

  async putFile(key: string, file: string, _mime: string, opts: { move?: boolean } = {}) {
    const p = this.localPath(key);
    await mkdir(path.dirname(p), { recursive: true });
    if (opts.move) {
      try {
        await rename(file, p);
        return;
      } catch (err) {
        // Different filesystem: fall back to a copy.
        if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
      }
    }
    await copyFile(file, p);
  }

  async get(key: string, range?: { start: number; end: number }) {
    const p = this.localPath(key);
    await stat(p);
    return createReadStream(p, range);
  }

  async stat(key: string) {
    try {
      const s = await stat(this.localPath(key));
      return s.isFile() ? { size: s.size } : null;
    } catch {
      return null;
    }
  }

  async delete(key: string) {
    await rm(this.localPath(key), { force: true });
  }

  async deletePrefix(prefix: string) {
    const dir = this.localPath(prefix.replace(/\/+$/, ''));
    await rm(dir, { recursive: true, force: true });
    // Remove now-empty parents up to the root, so the tree doesn't fill with empty folders.
    let parent = path.dirname(dir);
    while (parent.startsWith(path.resolve(this.root) + path.sep)) {
      const entries = await readdir(parent).catch(() => null);
      if (!entries || entries.length) break;
      await rm(parent, { recursive: true, force: true });
      parent = path.dirname(parent);
    }
  }

  async *list(prefix: string): AsyncIterable<string> {
    const root = path.resolve(this.root);
    // Walk from the deepest directory the prefix names, then filter by the full prefix.
    const dirPart = prefix.includes('/') ? prefix.slice(0, prefix.lastIndexOf('/')) : '';
    const start = dirPart ? this.localPath(dirPart) : root;
    const stack = [start];
    while (stack.length) {
      const dir = stack.pop()!;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(abs);
        else if (e.isFile()) {
          const key = path.relative(root, abs).split(path.sep).join('/');
          if (key.startsWith(prefix)) yield key;
        }
      }
    }
  }
}

class S3Storage implements Storage {
  kind = 's3' as const;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private client: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private s3: any;
  constructor(
    private cfg: NonNullable<Config['s3']>,
    private tmpDir: string,
  ) {}

  private async init() {
    if (this.client) return;
    try {
      // Optional dependency: installed by admins who configure S3.
      const mod = '@aws-sdk/client-s3';
      this.s3 = await import(mod);
    } catch {
      throw new Error('S3 storage configured but @aws-sdk/client-s3 is not installed');
    }
    this.client = new this.s3.S3Client({
      region: this.cfg.region,
      endpoint: this.cfg.endpoint,
      forcePathStyle: this.cfg.forcePathStyle,
      credentials:
        this.cfg.accessKeyId && this.cfg.secretAccessKey
          ? { accessKeyId: this.cfg.accessKeyId, secretAccessKey: this.cfg.secretAccessKey }
          : undefined,
    });
  }

  async put(key: string, data: Readable, _size: number, mime: string) {
    await this.init();
    // S3 needs an exact Content-Length, so spool the upload to a temp file first.
    const tmp = path.join(this.tmpDir, key.replace(/[^\w.-]/g, '_'));
    await mkdir(this.tmpDir, { recursive: true });
    try {
      await pipeline(data, createWriteStream(tmp));
      await this.putFile(key, tmp, mime);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  async putFile(key: string, file: string, mime: string, opts: { move?: boolean } = {}) {
    await this.init();
    const { size } = await stat(file);
    await this.client.send(
      new this.s3.PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Body: createReadStream(file),
        ContentLength: size,
        ContentType: mime,
      }),
    );
    if (opts.move) await rm(file, { force: true });
  }

  async get(key: string, range?: { start: number; end: number }) {
    await this.init();
    const out = await this.client.send(
      new this.s3.GetObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Range: range ? `bytes=${range.start}-${range.end}` : undefined,
      }),
    );
    return out.Body as Readable;
  }

  async stat(key: string) {
    await this.init();
    try {
      const out = await this.client.send(
        new this.s3.HeadObjectCommand({ Bucket: this.cfg.bucket, Key: key }),
      );
      return { size: Number(out.ContentLength ?? 0) };
    } catch {
      return null;
    }
  }

  async delete(key: string) {
    await this.init();
    await this.client.send(new this.s3.DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
  }

  async deletePrefix(prefix: string) {
    await this.init();
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new this.s3.ListObjectsV2Command({
          Bucket: this.cfg.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      const keys = (page.Contents ?? []).map((o: { Key: string }) => ({ Key: o.Key }));
      if (keys.length)
        await this.client.send(
          new this.s3.DeleteObjectsCommand({ Bucket: this.cfg.bucket, Delete: { Objects: keys } }),
        );
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  async *list(prefix: string): AsyncIterable<string> {
    await this.init();
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new this.s3.ListObjectsV2Command({
          Bucket: this.cfg.bucket,
          Prefix: prefix || undefined,
          ContinuationToken: token,
        }),
      );
      for (const o of (page.Contents ?? []) as { Key: string }[]) yield o.Key;
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}

export function createStorage(config: Config): Storage {
  return config.s3
    ? new S3Storage(config.s3, path.join(config.dataDir, 'tmp'))
    : new LocalStorage(config.filesDir);
}

/** Buffer → Readable helper. */
export const fromBuffer = (b: Buffer) => Readable.from(b);
