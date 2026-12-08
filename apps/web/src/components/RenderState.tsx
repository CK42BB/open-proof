// SPDX-License-Identifier: AGPL-3.0-only
// A version's preparation state: icon + text, never color alone (brand principle 3).
import { AlertCircle, Archive, Clock } from 'lucide-react';
import type { Version } from '@opensuite/proof-shared';
import { t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { useDerive } from '../lib/media/derive';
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
  const deriving = useDerive((s) => s.running[version.id]);
  if (version.renderStatus === 'ready') return null;
  if (version.renderStatus === 'needs_client')
    return (
      <span className="render-state" role={live ? 'status' : undefined}>
        {deriving ? (
          <span className="spinner" style={{ width: 14, height: 14 }} aria-hidden="true" />
        ) : (
          <Clock size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
        <span>
          {deriving ? (
            <>
              {/* The percentage is visible only; the status text stays the same while it runs. */}
              {t('Preparing previews in this browser…')}{' '}
              <span aria-hidden="true">
                {t('{pct}%', { pct: Math.round(deriving.progress * 100) })}
              </span>
            </>
          ) : detailed ? (
            t(
              'Waiting for a teammate’s browser to prepare previews. It happens when the uploader or a teammate opens this proof.',
            )
          ) : (
            t('Waiting to prepare')
          )}
        </span>
      </span>
    );
  // Retention removed the previews of an archived project; unarchiving prepares them again.
  // Nothing to retry here: a manager unarchives the project from its page.
  if (version.renderStatus === 'purged')
    return (
      <span className="render-state" role={live ? 'status' : undefined}>
        <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>
          {detailed
            ? t(
                'Previews were removed because this project is archived. Unarchive it to prepare them again.',
              )
            : t('Previews removed (archived)')}
        </span>
      </span>
    );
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
