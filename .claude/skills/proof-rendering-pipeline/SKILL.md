---
name: proof-rendering-pipeline
description: Build OpenProof's ingest and render pipeline - resumable tus uploads, checksums, type sniffing, the persisted job queue, isolated resource-capped render workers, per-format renderers (images/Deep Zoom, SVG, PDF/AI, PSD, optional ffmpeg/LibreOffice), rendition storage, typed render errors and fuzz testing. Use for any work in products/proof/server/src/modules/{uploads,render} or on supported formats.
---

# Ingest and render pipeline

Read PRD §6.3–6.4, §8.6 and ADRs 0007/0008 first. Core rule: **user files are hostile until rendered, and the main server process never parses them.**

## 1. Upload (tus)

- Mount `@tus/server` at `/api/v1/uploads` behind the normal auth hook. Use `@tus/file-store` (local) or `@tus/s3-store` (S3), based on the `core-files` storage kind.
- Each upload carries metadata `{ proofId? , projectId, folderId?, filename, note? }`. Validate it with Zod in `onUploadCreate` and check `canUploadVersion` / `canCreateProof` **before** accepting bytes.
- Enforce `OPROOF_MAX_UPLOAD_MB` in `onUploadCreate` (declared length) and again on finish (actual length).
- Hash **while streaming**: wrap the data store so each chunk updates a SHA-256 kept in upload metadata (resumable-safe: persist the hash state per chunk offset, or re-hash on finish if state is lost). On finish, compare with an optional client-declared hash (`Upload-Checksum` extension) when present.
- **Finalize** (`onUploadFinish`), all in one transaction:
  1. sniff the real type from magic bytes (first 4 KB) using the table in §3; reject a mismatch between extension and content only when the content type is _dangerous_ (HTML/SVG/JS disguised as image);
  2. check the duplicate hash against the proof's versions and warn in the response, without blocking;
  3. move the object to `proofs/<proofId>/v<n>/source` (S3: copy + delete);
  4. insert `proof_versions` (`render_status='queued'`) and `render_jobs`;
  5. publish `version.created`.
- A GC job deletes incomplete uploads older than 24 h.

## 2. Job runner and isolation

```ts
// SPDX-License-Identifier: AGPL-3.0-only
// modules/render/runner.ts — runs one render job in a child process with hard limits.
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function runIsolated(job: RenderJob, cfg: RenderConfig): Promise<RenderResult> {
  const dir = await mkdtemp(path.join(tmpdir(), 'oproof-r-'));
  const child = fork(new URL('./worker.js', import.meta.url), [], {
    execArgv: [`--max-old-space-size=${cfg.memoryMb}`],
    env: { NODE_ENV: 'production', OPROOF_RENDER_TMP: dir }, // no secrets, no DB URL
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    serialization: 'advanced',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), cfg.timeoutS * 1000);
  try {
    return await new Promise<RenderResult>((resolve, reject) => {
      child.once('message', (m: RenderResult) => resolve(m));
      child.once('exit', (code, sig) =>
        reject(new RenderError(sig === 'SIGKILL' ? 'timeout' : 'crashed', { code })),
      );
      child.send({ job, limits: cfg.limits });
    });
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
}
```

- **The worker receives only:** a storage read handle for the source (local path or presigned GET), a write target for renditions (temp dir; the parent uploads results), and limits. **No DB access, no secrets.**
- Concurrency: `OPROOF_RENDER_CONCURRENCY` (default `max(1, cpus − 1)`). Call `sharp.concurrency(1)` inside the worker so parallel jobs don't oversubscribe.
- **Container mode** (`OPROOF_RENDER_MODE=container`): the app enqueues, and a separate `oproof-renderer` process (same image, command `oproof render-worker`) claims jobs over the DB with `locked_until` leases. Compose runs it with `network_mode: none`, `read_only: true`, `tmpfs: /tmp`, `mem_limit`, and only the data volume mounted. It reaches the job table via a Unix socket to the app, or via the DB file when using SQLite on a shared volume. Prefer the socket API: `GET /internal/render/claim`, `POST /internal/render/:id/result`, authenticated with a token from `OPROOF_SECRET`.
- Retries: 3 attempts with backoff (10 s, 60 s, 300 s). Retry only typed-transient errors (`timeout` once, `crashed` once). Format errors are final.
- Progress: the worker sends `{progress: 0..1, stage}` messages; the parent throttles them to 2/s and publishes `render.progress`.

## 3. Type sniffing (magic bytes, first 4 KB)

| Kind                  | Signature                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| PDF / AI              | `%PDF-` within the first 1,024 bytes (AI with PDF compatibility also matches)                                |
| PSD/PSB               | `8BPS` + version `00 01` (PSD) or `00 02` (PSB)                                                              |
| PNG                   | `89 50 4E 47 0D 0A 1A 0A`                                                                                    |
| JPEG                  | `FF D8 FF`                                                                                                   |
| GIF                   | `GIF87a` / `GIF89a`                                                                                          |
| WebP                  | `RIFF....WEBP`                                                                                               |
| TIFF                  | `II*\0` / `MM\0*`                                                                                            |
| AVIF/HEIC/MP4/MOV/M4A | ISO-BMFF `ftyp` box at byte 4; brand decides (`avif`, `heic`, `isom`, `mp42`, `qt  `, `M4A `)                |
| WebM/MKV              | `1A 45 DF A3`                                                                                                |
| WAV                   | `RIFF....WAVE`                                                                                               |
| MP3                   | `ID3` or frame sync `FF Fx`                                                                                  |
| OGG                   | `OggS`                                                                                                       |
| FLAC                  | `fLaC`                                                                                                       |
| ZIP (Office/HTML pkg) | `PK\x03\x04` → inspect entries: `[Content_Types].xml` (OOXML), `mimetype` (ODF), `index.html` (HTML package) |
| SVG                   | text; after BOM/whitespace/XML decl, root element `<svg`                                                     |
| INDD                  | GUID `06 06 ED F5 D8 1D 46 E5 BD 31 EF E7 FE 74 B7 1D`                                                       |

An AI file without the PDF signature → `ai_no_pdf_compat`.

## 4. Renderers

Every renderer implements `render(src: SourceHandle, limits: Limits, out: RenditionWriter) → Promise<Metadata>` and throws `RenderError(code, detail)`.

### Images (`sharp`, Apache-2.0; libvips LGPL-3.0)

```ts
const img = sharp(src.path, {
  limitInputPixels: limits.maxInputMp * 1e6,
  failOn: 'error',
  sequentialRead: true,
});
const meta = await img.metadata(); // width, height, space ('srgb'|'cmyk'|'b-w'…), hasProfile, icc, density, pages
// Preview: sRGB, ≤ 4096 px long edge, WebP q=86 (lossless for ≤ 1 MP PNG with alpha)
await sharp(src.path, opts)
  .rotate()
  .resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true })
  .toColourspace('srgb')
  .webp({ quality: 86 })
  .toFile(out.path('preview', 0, 'webp'));
// Deep Zoom when long edge > 4096: libvips dz layout → <name>.dzi + <name>_files/<level>/<x>_<y>.webp
if (Math.max(meta.width!, meta.height!) > 4096)
  await sharp(src.path, opts)
    .rotate()
    .toColourspace('srgb')
    .tile({ size: 256, overlap: 1, layout: 'dz' })
    .webp({ quality: 85 })
    .toFile(out.dir('tiles') + '/image.dz');
```

- `.rotate()` with no args applies EXIF orientation. Store the **oriented** width and height as the page size (annotations live in oriented space).
- ICC: sharp converts to sRGB using the embedded profile. Record `color_mode` from `meta.space` and the profile **description** by parsing `meta.icc` with the `icc` package (MIT, `desc` tag). CMYK → flag "approximate".
- Multi-page TIFF / animated GIF: `pages` > 1. TIFF → treat as multi-page (one preview per page). GIF/WebP animation → preview is the original (browser animates) plus a first-frame poster.
- 16-bit and float images: let sharp tone-map (`.toColourspace('srgb')`). Note the original bit depth in metadata.

### SVG (`@resvg/resvg-js`, MPL-2.0)

- Parse with `new Resvg(svgText, { fitTo: { mode: 'width', value: target }, font: { loadSystemFonts: true }, imageRendering: 0 })`. resvg doesn't fetch remote resources. Strip `<script>` and `foreignObject` before parsing anyway (defence in depth).
- Target = min(2 × intrinsic width, 8,192). Then pass the PNG output through the image path. **Never serve the original SVG inline from the app origin.** Downloads use `Content-Disposition: attachment`.

### PDF and AI (`pdfjs-dist`, Apache-2.0)

- In Node use the **legacy build** of pdfjs-dist with its Node canvas support (`@napi-rs/canvas`). Verify the current import path and canvas factory against the pdfjs-dist release notes at build time; they change between majors.
- `getDocument({ data, isEvalSupported: false, disableFontFace: false, useSystemFonts: false, stopAtErrors: false, maxImageSize: limits.maxImagePixels })`.
- Per page (stop at `OPROOF_MAX_PDF_PAGES`):
  - `page.view` → size in points (store `page_sizes_json`, honouring `/Rotate`);
  - thumbnail at 320 px long edge and a preview raster at 2,048 px (fallback for weak clients);
  - `page.getTextContent()` → text layer JSON (items with transform + str), stored per page for search, highlight comments and text diff.
- Encrypted → `pdf_encrypted` ("This PDF is password-protected. Remove the password and upload it again.").
- The viewer renders vectors client-side with the same pdf.js major version, so server thumbnails match.

### PSD/PSB (`ag-psd`, MIT)

```ts
const psd = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, useImageData: true });
// psd.imageData = merged composite. If the file was saved without "Maximize Compatibility",
// the composite can be blank: detect "all pixels identical" with layers present → psd_no_composite.
```

- Encode the composite with sharp from raw RGBA (`sharp(buf, { raw: { width, height, channels: 4 } })`), then use the image path.
- P1 layers: a second pass with `skipLayerImageData: false`, writing each visible top-level layer as a PNG rendition + `layer_tree` JSON (name, visibility, bounds, blend mode). The viewer composites visibility toggles client-side. Layer blend fidelity is approximate; label the toggle "Preview layers".
- Guard memory: PSB at 30k×30k is 3.6 GB RGBA. Check `width*height` against `maxInputMp` from the header **before** `readPsd`.

### Video and audio (default image: no decoding)

- Server: sniff container, store size, set `render_status='needs_client'`. The uploader's browser (and later the first internal viewer's) produces metadata, poster, sprites and peaks. See the `proof-video-audio-review` skill.
- With `OPROOF_FFMPEG_PATH` set: run `ffprobe -v error -print_format json -show_streams -show_format` (no shell; args array; `-protocol_whitelist file`). If the browser can't play the codec (ProRes, DNx, HEVC without Safari) or the admin forces proxies, transcode **VP9 + Opus in WebM** (`-c:v libvpx-vp9 -b:v 0 -crf 32 -row-mt 1 -c:a libopus`), 1080p then 720p. Generate poster/sprites/peaks server-side and set `produced_by='server'`.
- Never pass user-controlled strings into ffmpeg arguments except the input path you created.

### Office (LibreOffice, optional)

`soffice --headless --norestore --nolockcheck --convert-to pdf --outdir <tmp> <file>` with a fresh `-env:UserInstallation=file:///<tmp>/lo` per job (isolation + no macros), and a timeout. Then run the PDF path on the output.

### INDD

Extract the XMP block (`<x:xmpmeta` … `</x:xmpmeta>`) and decode `xmpGImg:image` (base64 JPEG thumbnail) if present. Set the status to "Preview only — export a PDF from InDesign for full review."

## 5. Rendition writer and storage

- Keys: `proofs/<proofId>/v<n>/r/<kind>/<page-or-frame>/<variant>.<ext>`. Tiles: `…/r/tiles/<page>/image_files/<level>/<x>_<y>.webp` + `image.dzi`.
- The parent uploads worker output through `core-files` `Storage.put`, then inserts `renditions` rows in one transaction and sets `render_status='ready'`, then publishes `render.ready`.
- **Serving renditions:** `GET /api/v1/versions/:id/r/*` with authz (`canViewVersion`), long `Cache-Control: private, max-age=31536000, immutable` (keys are content-addressed by version) and `X-Content-Type-Options: nosniff`. With `OPROOF_CONTENT_URL`, redirect to short-lived signed URLs on the content origin instead.

## 6. Errors (typed, localized, actionable)

| Code                           | User message (en)                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `psd_no_composite`             | This PSD has no flattened preview. In Photoshop, turn on _Maximize Compatibility_ when saving, then upload it again.    |
| `ai_no_pdf_compat`             | This Illustrator file was saved without PDF compatibility. Save it again with _Create PDF Compatible File_ on.          |
| `pdf_encrypted`                | This PDF is password-protected. Remove the password and upload it again.                                                |
| `too_many_pixels`              | This image is larger than this server allows ({max} megapixels). Ask your admin, or export a smaller version.           |
| `too_many_pages`               | Only the first {max} pages were prepared for review.                                                                    |
| `codec_unsupported_in_browser` | This video uses {codec}, which browsers can't play. Export H.264 or VP9, or ask your admin to turn on video conversion. |
| `needs_ffmpeg`                 | Video conversion isn't set up on this server. Ask your admin to add ffmpeg (Admin guide → Media).                       |
| `corrupt`                      | We couldn't read this file. It may be damaged. Try exporting it again.                                                  |
| `timeout`                      | This file took too long to prepare. Try again, or ask your admin to raise the render time limit.                        |

## 7. Tests (required for M1)

- **Unit:** sniffing table (every row, including disguised SVG-as-PNG), limits math, rendition key builder.
- **Integration:** upload → finalize → job → renditions for one fixture per format (fixtures are original or CC0, listed in `REUSE.toml`).
- **Fuzz** (`pnpm test:fuzz`, nightly CI): mutate seed files (bit flips, truncation, header-size inflation such as PNG IHDR 60000×60000, zip bombs, PDF with recursive xrefs and huge `/Count`). Assert:
  - the **main process never crashes**;
  - each job ends in `ready` or a typed error;
  - no temp-dir leaks.

  Run 200 cases per PR and 5,000 nightly.

- **Isolation:** a renderer that tries `fetch('http://example.com')` in container mode fails (network none). A renderer exceeding memory is killed and the job is marked `crashed` once and then retried.
