// SPDX-License-Identifier: AGPL-3.0-only
// Type sniffing from magic bytes (first 4 KB). The extension is never trusted: it only picks
// error messages (an .ai file without PDF compatibility) and spots disguised active content.
// Table: .claude/skills/proof-rendering-pipeline §3.

export type Format =
  | 'pdf'
  | 'psd'
  | 'psb'
  | 'png'
  | 'jpeg'
  | 'gif'
  | 'webp'
  | 'tiff'
  | 'bmp'
  | 'avif'
  | 'heic'
  | 'mp4'
  | 'mov'
  | 'm4a'
  | 'webm'
  | 'wav'
  | 'mp3'
  | 'aac'
  | 'ogg'
  | 'flac'
  | 'ooxml'
  | 'odf'
  | 'html-package'
  | 'zip'
  | 'svg'
  | 'html'
  | 'indd'
  | 'unknown';

/** Which renderer handles a format in this release. Others are rejected with guidance. */
export type RendererKind =
  | 'image'
  | 'svg'
  | 'pdf'
  | 'psd'
  | 'media'
  /** Not for uploads: turns one of our own thumbnails into a JPEG (approval certificates). */
  | 'jpeg';

const RENDERERS: Partial<Record<Format, RendererKind>> = {
  png: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  tiff: 'image',
  avif: 'image',
  svg: 'svg',
  pdf: 'pdf',
  psd: 'psd',
  psb: 'psd',
  // Video and audio: browsers decode (ADR 0008). The server only sniffs the container, unless
  // an admin supplied ffmpeg.
  mp4: 'media',
  mov: 'media',
  webm: 'media',
  m4a: 'media',
  mp3: 'media',
  aac: 'media',
  wav: 'media',
  ogg: 'media',
  flac: 'media',
};

/** Formats that are audio unless the file turns out to carry a video track. */
export const AUDIO_FORMATS: ReadonlySet<Format> = new Set([
  'm4a',
  'mp3',
  'aac',
  'wav',
  'ogg',
  'flac',
]);

export const MIME: Record<Format, string> = {
  pdf: 'application/pdf',
  psd: 'image/vnd.adobe.photoshop', // brand-check-ignore: registered IANA media type
  psb: 'image/vnd.adobe.photoshop', // brand-check-ignore: registered IANA media type
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
  avif: 'image/avif',
  heic: 'image/heic',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4a: 'audio/mp4',
  webm: 'video/webm',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  ooxml: 'application/vnd.openxmlformats-officedocument',
  odf: 'application/vnd.oasis.opendocument',
  'html-package': 'application/zip',
  zip: 'application/zip',
  svg: 'image/svg+xml',
  html: 'text/html',
  indd: 'application/x-indesign', // brand-check-ignore: conventional media type name
  unknown: 'application/octet-stream',
};

/** File extensions accepted for upload in this release (checked again by sniffing). */
export const SUPPORTED_EXTENSIONS = [
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'tif',
  'tiff',
  'avif',
  'svg',
  'pdf',
  'ai',
  'psd',
  'psb',
  'mp4',
  'm4v',
  'mov',
  'webm',
  'mp3',
  'm4a',
  'aac',
  'wav',
  'ogg',
  'oga',
  'opus',
  'flac',
] as const;

const INDD_GUID = Buffer.from('0606edf5d81d46e5bd31efe7fe74b71d', 'hex');

const ascii = (b: Buffer, start: number, end: number) => b.subarray(start, end).toString('latin1');

function sniffZip(b: Buffer): Format {
  // The first local file header's name says what kind of package this is.
  if (b.length < 30) return 'zip';
  const nameLen = b.readUInt16LE(26);
  const name = ascii(b, 30, 30 + nameLen);
  if (name === '[Content_Types].xml') return 'ooxml';
  if (name === 'mimetype') return 'odf';
  if (/(^|\/)index\.html?$/i.test(name)) return 'html-package';
  return 'zip';
}

function sniffText(b: Buffer): Format {
  // Text formats: skip a BOM, whitespace, an XML declaration, comments and a doctype.
  let s = b.toString('utf8').replace(/^\uFEFF/, '');
  for (let i = 0; i < 20; i++) {
    const before = s;
    s = s
      .replace(/^\s+/, '')
      .replace(/^<\?xml[\s\S]*?\?>/, '')
      .replace(/^<!--[\s\S]*?-->/, '');
    if (/^<!doctype\s+svg/i.test(s)) s = s.replace(/^<!doctype[\s\S]*?>/i, '');
    if (s === before) break;
  }
  if (/^<svg[\s>:/]/i.test(s)) return 'svg';
  if (/^<!doctype\s+html|^<(html|head|body|script|iframe|meta)[\s>]/i.test(s)) return 'html';
  return 'unknown';
}

export function sniff(head: Buffer): Format {
  const b = head.subarray(0, 4096);
  if (b.length < 4) return 'unknown';
  if (b.subarray(0, Math.min(1024, b.length)).includes('%PDF-', 0, 'latin1')) return 'pdf';
  if (ascii(b, 0, 4) === '8BPS' && b.length >= 6) {
    const v = b.readUInt16BE(4);
    if (v === 1) return 'psd';
    if (v === 2) return 'psb';
  }
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a') return 'gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return 'wav';
  if (ascii(b, 0, 4) === 'II*\0' || ascii(b, 0, 4) === 'MM\0*') return 'tiff';
  if (ascii(b, 0, 2) === 'BM' && b.length >= 26 && b.readUInt32LE(2) > 26) return 'bmp';
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (['heic', 'heix', 'mif1', 'msf1', 'hevc'].includes(brand)) return 'heic';
    if (brand === 'qt  ') return 'mov';
    if (brand === 'M4A ' || brand === 'M4B ') return 'm4a';
    return 'mp4';
  }
  if (b.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (ascii(b, 0, 4) === 'OggS') return 'ogg';
  if (ascii(b, 0, 4) === 'fLaC') return 'flac';
  if (ascii(b, 0, 3) === 'ID3') return 'mp3';
  if (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0) return 'mp3';
  // ADTS AAC: sync word, layer bits 00.
  if (b[0] === 0xff && (b[1]! & 0xf6) === 0xf0) return 'aac';
  if (ascii(b, 0, 4) === 'PK\x03\x04') return sniffZip(b);
  if (b.subarray(0, 16).equals(INDD_GUID)) return 'indd';
  return sniffText(b);
}

export const rendererFor = (f: Format): RendererKind | null => RENDERERS[f] ?? null;

export const extensionOf = (filename: string) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(filename);
  return m ? m[1]!.toLowerCase() : '';
};

export const isSupportedExtension = (filename: string) =>
  (SUPPORTED_EXTENSIONS as readonly string[]).includes(extensionOf(filename));

export type Classification =
  | { ok: true; format: Format; renderer: RendererKind; mime: string }
  | { ok: false; format: Format; code: 'unsupported_format' | 'ai_no_pdf_compat' };

/** Decide what to do with a finished upload from its first bytes and its name. */
export function classify(head: Buffer, filename: string): Classification {
  const format = sniff(head);
  const ext = extensionOf(filename);
  if (ext === 'ai' && format !== 'pdf') return { ok: false, format, code: 'ai_no_pdf_compat' };
  const renderer = rendererFor(format);
  if (!renderer) return { ok: false, format, code: 'unsupported_format' };
  return { ok: true, format, renderer, mime: MIME[format] };
}
