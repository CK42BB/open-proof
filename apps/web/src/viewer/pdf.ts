// SPDX-License-Identifier: AGPL-3.0-only
// pdf.js in the browser, loaded only when a PDF is opened. Fonts, character maps and decoders
// come from the server's /pdfjs/ path, which serves the same pdf.js release the server renders
// thumbnails with, so both always agree (PRD F-3).
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
export const TextLayer = pdfjs.TextLayer;

export function openPdf(url: string) {
  return pdfjs.getDocument({
    url,
    withCredentials: false,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
    rangeChunkSize: 1 << 20,
  });
}
