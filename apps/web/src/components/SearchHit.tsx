// SPDX-License-Identifier: AGPL-3.0-only
// How a search hit reads, shared by the search page and the quick switcher: an icon, a title
// that says what it is, and the snippet with the matched words marked.
import { FileImage, FileText, MessageSquare } from 'lucide-react';
import type { SearchHit } from '@opensuite/proof-shared';
import { t } from '../lib/i18n';
import { markSegments } from '../lib/search';

export function hitTitle(hit: SearchHit) {
  if (hit.kind === 'comment')
    return hit.threadNumber
      ? t('Comment {n} on {proof}', { n: hit.threadNumber, proof: hit.proofName })
      : t('Comment on {proof}', { proof: hit.proofName });
  if (hit.kind === 'page')
    return hit.page !== null
      ? t('Page {n} of {proof}', { n: hit.page + 1, proof: hit.proofName })
      : t('Text in {proof}', { proof: hit.proofName });
  return hit.proofName;
}

export const hitKindLabel = (hit: SearchHit) =>
  hit.kind === 'comment' ? t('Comment') : hit.kind === 'page' ? t('PDF text') : t('Proof');

export function HitIcon({ hit, size = 16 }: { hit: SearchHit; size?: number }) {
  const Icon = hit.kind === 'comment' ? MessageSquare : hit.kind === 'page' ? FileText : FileImage;
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" />;
}

/** The snippet as text, with matched words in <mark> (plain text: React escapes it). */
export function Snippet({ hit }: { hit: SearchHit }) {
  if (!hit.snippet) return null;
  return (
    <>
      {markSegments(hit.snippet, hit.marks).map((s, i) =>
        s.mark ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>,
      )}
    </>
  );
}
