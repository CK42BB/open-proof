// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { classify, isSupportedExtension, sniff } from './sniff.js';

const bytes = (...parts: Array<string | number[]>) =>
  Buffer.concat(
    parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))),
  );
const pad = (b: Buffer, n = 64) => Buffer.concat([b, Buffer.alloc(Math.max(0, n - b.length))]);
const ftyp = (brand: string) => pad(bytes([0, 0, 0, 0x18], 'ftyp', brand));
const zipWith = (name: string) => {
  const h = Buffer.alloc(30);
  h.write('PK\x03\x04', 0, 'latin1');
  h.writeUInt16LE(name.length, 26);
  return Buffer.concat([h, Buffer.from(name)]);
};

describe('sniff', () => {
  const table: Array<[string, Buffer, string]> = [
    ['PDF', bytes('%PDF-1.7\n'), 'pdf'],
    ['PDF after junk (AI with PDF compat)', bytes('%!PS-3.0\n'.repeat(10), '%PDF-1.5'), 'pdf'],
    ['PSD', pad(bytes('8BPS', [0, 1])), 'psd'],
    ['PSB', pad(bytes('8BPS', [0, 2])), 'psb'],
    ['PNG', pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'png'],
    ['JPEG', pad(bytes([0xff, 0xd8, 0xff, 0xe0])), 'jpeg'],
    ['GIF87a', pad(bytes('GIF87a')), 'gif'],
    ['GIF89a', pad(bytes('GIF89a')), 'gif'],
    ['WebP', pad(bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ')), 'webp'],
    ['WAV', pad(bytes('RIFF', [0, 0, 0, 0], 'WAVEfmt ')), 'wav'],
    ['TIFF LE', pad(bytes('II*\0')), 'tiff'],
    ['TIFF BE', pad(bytes('MM\0*')), 'tiff'],
    ['BMP', pad(bytes('BM', [0x36, 0x10, 0, 0])), 'bmp'],
    ['AVIF', ftyp('avif'), 'avif'],
    ['HEIC', ftyp('heic'), 'heic'],
    ['MOV', ftyp('qt  '), 'mov'],
    ['M4A', ftyp('M4A '), 'm4a'],
    ['MP4', ftyp('isom'), 'mp4'],
    ['WebM/MKV', pad(bytes([0x1a, 0x45, 0xdf, 0xa3])), 'webm'],
    ['OGG', pad(bytes('OggS')), 'ogg'],
    ['FLAC', pad(bytes('fLaC')), 'flac'],
    ['MP3 ID3', pad(bytes('ID3')), 'mp3'],
    ['MP3 frame sync', pad(bytes([0xff, 0xfb, 0x90, 0x00])), 'mp3'],
    ['AAC ADTS', pad(bytes([0xff, 0xf1, 0x50, 0x80])), 'aac'],
    ['OOXML', zipWith('[Content_Types].xml'), 'ooxml'],
    ['ODF', zipWith('mimetype'), 'odf'],
    ['HTML package', zipWith('banner/index.html'), 'html-package'],
    ['other zip', zipWith('readme.txt'), 'zip'],
    ['INDD', pad(Buffer.from('0606edf5d81d46e5bd31efe7fe74b71d', 'hex')), 'indd'],
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'svg'],
    [
      'SVG with declaration, comment and doctype',
      bytes('  <?xml version="1.0"?>\n<!-- hi -->\n<!DOCTYPE svg PUBLIC "x" "y">\n<svg>'),
      'svg',
    ],
    ['HTML', bytes('<!doctype html><html>'), 'html'],
    ['bare script', bytes('<script>alert(1)</script>'), 'html'],
    ['text', bytes('hello world'), 'unknown'],
    ['tiny', bytes('ab'), 'unknown'],
  ];
  it.each(table)('%s', (_name, buf, expected) => {
    expect(sniff(buf)).toBe(expected);
  });

  it('reads a BOM-prefixed SVG', () => {
    expect(sniff(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<svg/>')]))).toBe(
      'svg',
    );
  });
});

describe('classify', () => {
  const png = pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  it('trusts content over the extension', () => {
    expect(classify(png, 'photo.jpg')).toMatchObject({
      ok: true,
      format: 'png',
      renderer: 'image',
    });
    expect(classify(bytes('%PDF-1.4'), 'deck.ai')).toMatchObject({ ok: true, renderer: 'pdf' });
  });

  it('rejects SVG or HTML disguised as an image', () => {
    expect(classify(bytes('<html><script>x</script>'), 'cat.png')).toMatchObject({
      ok: false,
      code: 'unsupported_format',
    });
    expect(classify(bytes('<svg onload="x"/>'), 'cat.png')).toMatchObject({
      ok: true,
      renderer: 'svg',
    });
  });

  it('explains .ai files saved without PDF compatibility', () => {
    expect(classify(bytes('%!PS-3.0 '), 'logo.ai')).toMatchObject({
      ok: false,
      code: 'ai_no_pdf_compat',
    });
  });

  it('accepts PSD, video and audio (M3)', () => {
    expect(classify(pad(bytes('8BPS', [0, 1])), 'a.psd')).toMatchObject({
      ok: true,
      format: 'psd',
      renderer: 'psd',
    });
    expect(classify(pad(bytes('8BPS', [0, 2])), 'a.psb')).toMatchObject({
      ok: true,
      renderer: 'psd',
    });
    expect(classify(ftyp('isom'), 'clip.mp4')).toMatchObject({ ok: true, renderer: 'media' });
    expect(classify(ftyp('qt  '), 'clip.mov')).toMatchObject({ ok: true, format: 'mov' });
    expect(classify(pad(bytes([0xff, 0xf1, 0x50, 0x80])), 'a.aac')).toMatchObject({
      ok: true,
      renderer: 'media',
    });
    expect(classify(pad(bytes('fLaC')), 'a.flac')).toMatchObject({ ok: true, renderer: 'media' });
  });

  it('rejects formats this release does not review yet', () => {
    expect(classify(pad(bytes('BM', [0x80, 0, 0, 0])), 'a.bmp')).toMatchObject({
      ok: false,
      code: 'unsupported_format',
    });
    expect(classify(ftyp('heic'), 'a.heic')).toMatchObject({ ok: false, format: 'heic' });
  });

  it('checks extensions before accepting bytes', () => {
    expect(isSupportedExtension('Final v2.PDF')).toBe(true);
    expect(isSupportedExtension('clip.mov')).toBe(true);
    expect(isSupportedExtension('voice.opus')).toBe(true);
    expect(isSupportedExtension('deck.key')).toBe(false);
    expect(isSupportedExtension('noext')).toBe(false);
  });
});
