// SPDX-License-Identifier: AGPL-3.0-only
// Streaming .tar.gz archives for backup and export. Nothing is held in memory: rows are spooled
// to a temp file (a tar header needs the size up front), files stream straight from storage.
// Every entry's SHA-256 is computed on the way through and written last as SHA256SUMS, in the
// format `sha256sum -c` reads, so an archive can be checked with standard tools too.
/* eslint-disable @typescript-eslint/no-explicit-any -- tables and rows are read by name at run time */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Readable, Transform, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import tar from 'tar-stream';
import { product } from '@opensuite/brand';

export const SUMS = 'SHA256SUMS';

/** A pass-through that hashes and counts what flows through it. */
export function hasher() {
  const h = createHash('sha256');
  let bytes = 0;
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      h.update(chunk);
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  let hex: string | null = null;
  return { stream: t, digest: () => (hex ??= h.digest('hex')), bytes: () => bytes };
}

export class ArchiveWriter {
  private pack = tar.pack();
  private done: Promise<void>;
  private sums: string[] = [];
  private tmp: Promise<string>;
  private seq = 0;
  readonly mtime = new Date();

  constructor(file: string) {
    this.done = pipeline(this.pack, createGzip(), createWriteStream(file, { mode: 0o600 }));
    // Surface write errors (disk full) at the next await rather than as an unhandled rejection.
    this.done.catch(() => {});
    this.tmp = mkdtemp(path.join(tmpdir(), `${product.code}-archive-`));
  }

  private async entry(name: string, size: number, src: Readable) {
    const h = hasher();
    const sink = this.pack.entry({
      name,
      size,
      mode: 0o600,
      mtime: this.mtime,
    }) as unknown as Writable;
    await pipeline(src, h.stream, sink);
    if (h.bytes() !== size)
      throw new Error(
        `${name} changed while it was being archived (${h.bytes()} of ${size} bytes)`,
      );
    this.sums.push(`${h.digest()}  ${name}`);
    return h.digest();
  }

  /** Add a small in-memory entry. */
  async addBuffer(name: string, data: Buffer | string) {
    const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
    return this.entry(name, b.length, Readable.from([b]));
  }

  /** Add a stream of known size (a stored file). Returns its SHA-256. */
  async addStream(name: string, size: number, src: Readable) {
    return this.entry(name, size, src);
  }

  /** Add JSON Lines, spooled to a temp file first. Returns the number of lines written. */
  async addLines(name: string, lines: AsyncIterable<unknown>) {
    const file = path.join(await this.tmp, `${++this.seq}.jsonl`);
    let n = 0;
    const out = new PassThrough();
    const written = pipeline(out, createWriteStream(file));
    for await (const l of lines) {
      if (!out.write(JSON.stringify(l) + '\n'))
        await new Promise((r) => out.once('drain', r as () => void));
      n++;
    }
    out.end();
    await written;
    const { size } = await stat(file);
    await this.entry(name, size, createReadStream(file));
    await rm(file, { force: true });
    return n;
  }

  async close() {
    await this.addBuffer(SUMS, this.sums.join('\n') + '\n');
    this.pack.finalize();
    await this.done;
    await rm(await this.tmp, { recursive: true, force: true });
  }

  /** Give up: stop writing and remove the temp files (the caller removes the archive). */
  async abort() {
    this.pack.destroy();
    await this.done.catch(() => {});
    await rm(await this.tmp, { recursive: true, force: true });
  }
}

export interface ArchiveEntry {
  name: string;
  size: number;
  stream: Readable;
}

/**
 * Read an archive entry by entry. Each entry must be consumed (or `stream.resume()`d) before
 * the next one arrives.
 */
export async function* readArchive(file: string): AsyncIterable<ArchiveEntry> {
  const extract = tar.extract();
  const feed = pipeline(createReadStream(file), createGunzip(), extract);
  let failed: unknown = null;
  feed.catch((err) => {
    failed = err;
    extract.destroy(err as Error);
  });
  try {
    for await (const e of extract) {
      const stream = e as unknown as Readable;
      if (e.header.type !== 'file') {
        stream.resume();
        continue;
      }
      let ended = false;
      stream.once('end', () => (ended = true));
      yield { name: e.header.name, size: e.header.size ?? 0, stream };
      // If the consumer didn't read it all, drain it so the archive moves on.
      if (!ended) {
        await new Promise<void>((r) => {
          stream.once('end', () => r());
          stream.resume();
        });
      }
    }
  } catch (err) {
    throw failed ?? err;
  }
  await feed;
}

/** Read a whole (small) entry into memory. */
export async function readAll(stream: Readable, limit = 64 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of stream) {
    n += (c as Buffer).length;
    if (n > limit) throw new Error('Archive entry is larger than expected');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Parse JSON Lines from an entry, a line at a time. */
export async function* readLines(stream: Readable): AsyncIterable<Record<string, unknown>> {
  let rest = '';
  for await (const c of stream) {
    rest += (c as Buffer).toString('utf8');
    let i: number;
    while ((i = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, i);
      rest = rest.slice(i + 1);
      if (line.trim()) yield JSON.parse(line) as Record<string, unknown>;
    }
  }
  if (rest.trim()) yield JSON.parse(rest) as Record<string, unknown>;
}

/**
 * First pass over an archive: hash every entry and compare with SHA256SUMS, and return the
 * parsed manifest. Nothing is changed until an archive passes this check.
 */
export async function verifyArchive(
  file: string,
  expectFormat: string,
  keep: string[] = [],
): Promise<{ manifest: Record<string, any>; names: string[]; kept: Map<string, Buffer> }> {
  const actual = new Map<string, string>();
  const kept = new Map<string, Buffer>();
  let manifest: Record<string, any> | null = null;
  let sums: string | null = null;
  try {
    for await (const e of readArchive(file)) {
      if (e.name === SUMS) {
        sums = (await readAll(e.stream)).toString('utf8');
        continue;
      }
      if (e.name === 'manifest.json') {
        const b = await readAll(e.stream);
        actual.set(e.name, createHash('sha256').update(b).digest('hex'));
        manifest = JSON.parse(b.toString('utf8'));
        continue;
      }
      if (keep.includes(e.name)) {
        const b = await readAll(e.stream);
        actual.set(e.name, createHash('sha256').update(b).digest('hex'));
        kept.set(e.name, b);
        continue;
      }
      const h = hasher();
      await pipeline(e.stream, h.stream, new PassThrough().resume());
      actual.set(e.name, h.digest());
    }
  } catch (err) {
    throw new Error(`This file isn't a readable archive: ${(err as Error).message}`, {
      cause: err,
    });
  }
  if (!manifest || manifest.format !== expectFormat)
    throw new Error(
      `This isn't ${expectFormat === 'oproof-backup' ? 'a backup' : 'an export'} file (no ${expectFormat} manifest).`,
    );
  if (sums === null) throw new Error(`The archive is incomplete (${SUMS} is missing).`);
  const expected = new Map<string, string>();
  for (const line of sums.split('\n').filter(Boolean)) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (m) expected.set(m[2]!, m[1]!);
  }
  for (const [name, hash] of expected) {
    if (!actual.has(name)) throw new Error(`The archive is incomplete: ${name} is missing.`);
    if (actual.get(name) !== hash) throw new Error(`Checksum mismatch for ${name}.`);
  }
  for (const name of actual.keys())
    if (!expected.has(name)) throw new Error(`Unexpected entry ${name} (not in ${SUMS}).`);
  return { manifest, names: [...actual.keys()], kept };
}
