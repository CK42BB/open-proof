// SPDX-License-Identifier: AGPL-3.0-only
// A version's preparation state: icon + text, never color alone (brand principle 3).
import { AlertCircle, Clock } from 'lucide-react';
import type { Version } from '@opensuite/proof-shared';
import { t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { renderErrorMessage } from '../lib/renderErrors';

/** In lists, pass `live={false}`: one page-level region announces ready/failed instead. */
export function RenderState({
  version,
  detailed = false,
  live = true,
}: {
  version: Version;
  detailed?: boolean;
  live?: boolean;
}) {
  const progress = useProjects((s) => s.progress.get(version.id));
  if (version.renderStatus === 'ready') return null;
  if (version.renderStatus === 'failed')
    return (
      <span className="render-state render-failed" role={live ? 'status' : undefined}>
        <AlertCircle size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>
          {detailed && version.renderError
            ? renderErrorMessage(version.renderError.code, version.renderError.detail)
            : t('Couldn’t prepare this file')}
        </span>
      </span>
    );
  const pct = progress !== undefined ? Math.round(progress * 100) : null;
  return (
    <span className="render-state" role={live ? 'status' : undefined}>
      {version.renderStatus === 'processing' ? (
        <span className="spinner" style={{ width: 14, height: 14 }} aria-hidden="true" />
      ) : (
        <Clock size={16} strokeWidth={1.75} aria-hidden="true" />
      )}
      <span>
        {version.renderStatus === 'processing'
          ? pct !== null
            ? t('Preparing… {pct}%', { pct })
            : t('Preparing…')
          : t('Waiting to prepare')}
      </span>
    </span>
  );
}
