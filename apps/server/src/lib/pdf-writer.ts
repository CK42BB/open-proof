// SPDX-License-Identifier: AGPL-3.0-only
// A tiny PDF writer for self-tests (`doctor`) and test fixtures. Not a general PDF library.

export interface PdfPage {
  /** Page size in points (default US Letter). */
  w?: number;
  h?: number;
  text?: string;
  rotate?: 0 | 90 | 180 | 270;
}

/**
 * A minimal, valid PDF 1.4 writer: one Helvetica text line and a filled box per page.
 * Enough to exercise page counts, sizes, /Rotate, thumbnails and text extraction.
 */
export function makePdf(pages: PdfPage[] | number, opts: { encrypt?: boolean } = {}): Buffer {
  const list: PdfPage[] =
    typeof pages === 'number'
      ? Array.from({ length: pages }, (_, i) => ({ text: `Page ${i + 1}` }))
      : pages;
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (const p of list) {
    const w = p.w ?? 612;
    const h = p.h ?? 792;
    const text = (p.text ?? '').replace(/[()\\]/g, '');
    const stream = `0.2 0.4 0.8 rg 36 36 ${w - 72} ${Math.round(h / 4)} re f BT /F1 24 Tf 72 ${h - 96} Td (${text}) Tj ET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${w} ${h}]${p.rotate ? ` /Rotate ${p.rotate}` : ''} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  // A (fake) standard security handler is enough for readers to treat the file as encrypted.
  const encrypt = opts.encrypt
    ? add(
        '<< /Filter /Standard /V 1 /R 2 /O <' +
          'a'.repeat(64) +
          '> /U <' +
          'b'.repeat(64) +
          '> /P -4 >>',
      )
    : 0;

  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${encrypt ? ` /Encrypt ${encrypt} 0 R /ID [<${'c'.repeat(32)}> <${'c'.repeat(32)}>]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A PDF whose pages are full-bleed JPEG images (demo artwork, multi-page fixtures). */
export function makeImagePdf(
  pages: Array<{ jpeg: Buffer; px: { w: number; h: number }; pt: { w: number; h: number } }>,
): Buffer {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    chunks.push(buf);
    length += buf.length;
  };
  const objects: Array<Array<Buffer | string>> = [];
  const add = (parts: Array<Buffer | string>) => objects.push(parts) && objects.length;
  const catalog = add([]);
  const pagesObj = add([]);
  const kids: number[] = [];
  for (const p of pages) {
    const img = add([
      `<< /Type /XObject /Subtype /Image /Width ${p.px.w} /Height ${p.px.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
      p.jpeg,
      '\nendstream',
    ]);
    const draw = `q ${p.pt.w} 0 0 ${p.pt.h} 0 0 cm /Im0 Do Q`;
    const content = add([`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`]);
    kids.push(
      add([
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${p.pt.w} ${p.pt.h}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${content} 0 R >>`,
      ]),
    );
  }
  objects[catalog - 1] = [`<< /Type /Catalog /Pages ${pagesObj} 0 R >>`];
  objects[pagesObj - 1] = [
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`,
  ];
  push('%PDF-1.4\n%âãÏÓ\n');
  objects.forEach((parts, i) => {
    offsets.push(length);
    push(`${i + 1} 0 obj\n`);
    for (const part of parts) push(part);
    push('\nendobj\n');
  });
  const xref = length;
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) tail += `${String(o).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(tail);
  return Buffer.concat(chunks);
}
