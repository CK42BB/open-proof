// SPDX-License-Identifier: AGPL-3.0-only
// Typed render errors → what happened, why, and what to do next (brand voice §2, PRD §8.6).
import type { RenderErrorCode } from '@opensuite/proof-shared';
import { t } from './i18n';

export function renderErrorMessage(code: RenderErrorCode, detail: Record<string, unknown> = {}) {
  switch (code) {
    case 'unsupported_format':
      return t(
        'We can’t review this kind of file yet. Upload an image, an SVG, a PDF or an .ai file saved with PDF compatibility.',
      );
    case 'ai_no_pdf_compat':
      return t(
        'This .ai file was saved without PDF compatibility. Save it again with “Create PDF Compatible File” turned on, then upload it.',
      );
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
