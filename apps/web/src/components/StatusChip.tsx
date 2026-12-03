// SPDX-License-Identifier: AGPL-3.0-only
// Proof status (PRD D-5): always an icon and a text label, the status color only on the icon
// (brand §3: status is never color alone).
import { CircleCheckBig, CircleDashed, CheckCircle2, Clock, RotateCcw } from 'lucide-react';
import type { ProofStatus } from '@opensuite/proof-shared';
import { t } from '../lib/i18n';

export const STATUS: Record<ProofStatus, { label: () => string; Icon: typeof Clock }> = {
  draft: { label: () => t('Draft'), Icon: CircleDashed },
  in_review: { label: () => t('In review'), Icon: Clock },
  changes_required: { label: () => t('Changes required'), Icon: RotateCcw },
  approved_with_changes: { label: () => t('Approved with changes'), Icon: CheckCircle2 },
  approved: { label: () => t('Approved'), Icon: CircleCheckBig },
};

export function StatusChip({ status, size = 'md' }: { status: ProofStatus; size?: 'sm' | 'md' }) {
  const { label, Icon } = STATUS[status];
  return (
    <span className={`status-chip s-${status} ${size === 'sm' ? 'small' : ''}`}>
      <Icon size={size === 'sm' ? 14 : 16} strokeWidth={1.75} aria-hidden="true" />
      {label()}
    </span>
  );
}
