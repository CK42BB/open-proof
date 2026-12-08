// SPDX-License-Identifier: AGPL-3.0-only
// Minimal streaming ZIP reader (stored and deflate entries) for archive import, without adding a
// dependency. Ported from Chat apps/server/src/lib/zip.ts @ f8ce681 (the central-directory walk).
// Proof changes: entries stream from the file instead of being read whole into memory (proofs can
// be gigabytes), every entry is checked against its declared size and CRC-32 while streaming, and
// `openZip` enforces zip-bomb limits (entry count, total size, compression ratio) and refuses
// unsafe paths (absolute, `..`, drive letters) before anything is read. No ZIP64 (4 GB limit).
import { closeSync, createReadStream, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';

export interface ZipEntry {
  /** Normalized path inside the archive, `/`-separated. */
  name: string;
  size: number;
  compressedSize: number;
  /** A stream of the entry's bytes; errors if they don't match the declared size or CRC. */
  stream(): Readable;
}

export interface ZipLimits {
  maxEntries: number;
  /** Total uncompressed bytes. */
  maxTotalBytes: number;
  maxEntryBytes: number;
  /** Uncompressed / compressed, for entries over 1 MB. Real images and PDFs stay far below. */
  maxRatio: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 20_000,
  maxTotalBytes: 0xffffffff,
  maxEntryBytes: 0xffffffff,
  maxRatio: 200,
};

export class ZipError extends Error {}

export interface ZipReader {
  entries: ZipEntry[];
  /** Entries refused for their path, with the reason (reported, not imported). */
  refused: Array<{ name: string; reason: string }>;
  close(): void;
}

function readAt(fd: number, pos: number, len: number) {
  const buf = Buffer.alloc(len);
  let off = 0;
  while (off < len) {
    const n = readSync(fd, buf, off, len - off, pos + off);
    if (n === 0) throw new ZipError('The ZIP file ends early (incomplete upload?)');
    off += n;
  }
  return buf;
}

/** A safe relative path, or null. Backslashes count as separators (archives made on Windows). */
export function safeEntryPath(raw: string): string | null {
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.includes('\0')) return null;
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.some((p) => p === '..')) return null;
  const norm = path.posix.join(...parts);
  return norm.startsWith('..') ? null : norm;
}

/** Skipped silently: operating-system clutter, not user files. */
export const isClutter = (name: string) =>
  /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/i.test(name) ||
  /(^|\/)\._[^/]*$/.test(name);

export function openZip(file: string, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipReader {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const tailLen = Math.min(size, 65_557);
    if (tailLen < 22) throw new ZipError('Not a ZIP file');
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('Not a ZIP file');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdOffset === 0xffffffff)
      throw new ZipError(
        'This ZIP is larger than 4 GB (ZIP64). Split it into smaller archives, or ask an admin to import the folder from the server.',
      );
    if (count > limits.maxEntries)
      throw new ZipError(`This ZIP has ${count} files; the limit is ${limits.maxEntries}.`);
    if (cdOffset + cdSize > size) throw new ZipError('The ZIP file is damaged');
    const cd = readAt(fd, cdOffset, cdSize);
    let p = 0;
    let total = 0;
    const entries: ZipEntry[] = [];
    const refused: ZipReader['refused'] = [];
    for (let n = 0; n < count; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new ZipError('The ZIP file is damaged');
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compSize = cd.readUInt32LE(p + 20);
      const rawSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOff = cd.readUInt32LE(p + 42);
      // Bit 11 = UTF-8 names. Older tools use CP437, which matches UTF-8 for ASCII names.
      const raw = cd.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1');
      p += 46 + nameLen + extraLen + commentLen;
      if (raw.endsWith('/') || raw.endsWith('\\')) continue;
      const name = safeEntryPath(raw);
      if (!name) {
        refused.push({ name: raw, reason: 'unsafe path (absolute or outside the archive)' });
        continue;
      }
      if (isClutter(name)) continue;
      if (flags & 0x1) {
        refused.push({ name, reason: 'encrypted (password-protected ZIP)' });
        continue;
      }
      if (method !== 0 && method !== 8) {
        refused.push({ name, reason: `compression method ${method} isn’t supported` });
        continue;
      }
      if (rawSize > limits.maxEntryBytes) {
        refused.push({ name, reason: 'larger than the upload limit' });
        continue;
      }
      if (rawSize > 1024 * 1024 && rawSize > Math.max(1, compSize) * limits.maxRatio)
        throw new ZipError(
          `“${name}” expands ${Math.round(rawSize / Math.max(1, compSize))} times; this looks like a ZIP bomb, so the archive was refused.`,
        );
      total += rawSize;
      if (total > limits.maxTotalBytes)
        throw new ZipError('The files in this ZIP add up to more than the import limit allows.');
      entries.push({
        name,
        size: rawSize,
        compressedSize: compSize,
        stream() {
          const head = readAt(fd, localOff, 30);
          if (head.readUInt32LE(0) !== 0x04034b50) throw new ZipError('The ZIP file is damaged');
          const start = localOff + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
          if (start + compSize > size) throw new ZipError('The ZIP file is damaged');
          const src: Readable =
            compSize === 0
              ? Readable.from([])
              : createReadStream(file, { start, end: start + compSize - 1 });
          let seen = 0;
          let sum = 0;
          const check = new Transform({
            transform(chunk: Buffer, _e, cb) {
              seen += chunk.length;
              if (seen > rawSize) return cb(new ZipError(`“${name}” is larger than declared`));
              sum = crc32(chunk, sum);
              cb(null, chunk);
            },
            flush(cb) {
              if (seen !== rawSize) return cb(new ZipError(`“${name}” is shorter than declared`));
              if (sum >>> 0 !== crc >>> 0) return cb(new ZipError(`“${name}” is damaged (CRC)`));
              cb();
            },
          });
          const fail = (err: Error) => check.destroy(err);
          if (method === 8) {
            const inflate = createInflateRaw();
            src.on('error', fail);
            inflate.on('error', fail);
            return src.pipe(inflate).pipe(check);
          }
          src.on('error', fail);
          return src.pipe(check);
        },
      });
    }
    return { entries, refused, close: () => closeSync(fd) };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}
