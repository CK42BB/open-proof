// SPDX-License-Identifier: AGPL-3.0-only
// Typed render errors → what happened, why, and what to do next (brand voice §2, PRD §8.6).
import type { RenderErrorCode } from '@opensuite/proof-shared';
import { t } from './i18n';

export function renderErrorMessage(code: RenderErrorCode, detail: Record<string, unknown> = {}) {
  switch (code) {
    case 'unsupported_format':
      return t(
        'We can’t review this kind of file yet. Upload an image, an SVG, a PDF, an .ai or .psd file, a video or an audio file.',
      );
    case 'ai_no_pdf_compat':
      return t(
        'This .ai file was saved without PDF compatibility. Save it again with “Create PDF Compatible File” turned on, then upload it.',
      );
    case 'psd_no_composite':
      return t(
        // Nominative: names the app whose setting fixes the file (the brand corpus §2 example).
        'This PSD has no flattened preview. In Photoshop, turn on Maximize Compatibility when saving, then upload it again.', // brand-check-ignore: nominative fix instruction
      );
    case 'codec_unsupported_in_browser':
      return t(
        '{browser} can’t play this file’s {codec} video. Export it as H.264 MP4 or VP9 WebM and upload it again, open it in a browser that plays it, or ask your admin to set up ffmpeg so the server makes a playable copy.',
        {
          browser:
            typeof detail.browser === 'string' && detail.browser !== 'this browser'
              ? detail.browser
              : t('This browser'),
          codec: String(detail.codec ?? '?'),
        },
      );
    case 'needs_ffmpeg':
      return t(
        'This server’s ffmpeg couldn’t process the file. Ask your admin to check the ffmpeg setup.',
      );
    case 'variable_frame_rate':
      return t('Variable frame rate: frame numbers are approximate, so comments are kept by time.');
    case 'pdf_encrypted':
      return t('This PDF is password-protected. Remove the password and upload it again.');
    case 'too_many_pixels':
      return t(
        'This image is larger than this server allows ({max} megapixels). Ask your admin, or export a smaller version.',
        {
          max: String(detail.max ?? '?'),
        },
      );
    case 'too_many_pages':
      return t('Only the first {max} pages were prepared for review.', {
        max: String(detail.max ?? '?'),
      });
    case 'timeout':
      return t(
        'This file took too long to prepare. Try again, or ask your admin to raise the render time limit.',
      );
    case 'crashed':
      return t(
        'Preparing this file used more memory than this server allows. Try again, or ask your admin to raise the limit.',
      );
    case 'corrupt':
      return t('We couldn’t read this file. It may be damaged. Try exporting it again.');
    default:
      return t(
        'Something went wrong while preparing this file. Try again; if it keeps happening, ask your admin to check the logs.',
      );
  }
}
