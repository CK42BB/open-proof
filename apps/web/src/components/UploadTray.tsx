// SPDX-License-Identifier: AGPL-3.0-only
// Upload progress, pinned to the bottom corner while files upload. Pause, resume, cancel.
import { CheckCircle2, AlertCircle, Pause, Play, X } from 'lucide-react';
import { t, plural } from '../lib/i18n';
import { useUploads } from '../lib/uploads';
import { formatBytes } from '../lib/format';

export function UploadTray() {
  const { items, pause, resume, cancel, clearFinished } = useUploads();
  if (!items.length) return null;
  const active = items.filter((i) => i.status === 'uploading' || i.status === 'finishing').length;
  return (
    <section className="upload-tray" aria-label={t('Uploads')}>
      <div className="upload-tray-head">
        <strong aria-live="polite">
          {active
            ? plural(active, 'Uploading {n} file', 'Uploading {n} files')
            : t('Uploads finished')}
        </strong>
        {items.some((i) => i.status === 'done') && (
          <button type="button" className="link-btn small" onClick={clearFinished}>
            {t('Clear finished')}
          </button>
        )}
      </div>
      <ul>
        {items.map((i) => {
          const pct = i.size ? Math.round((i.sent / i.size) * 100) : 100;
          return (
            <li key={i.key} className={`upload-item upload-${i.status}`}>
              <div className="upload-line">
                {i.status === 'done' && (
                  <CheckCircle2
                    size={16}
                    strokeWidth={1.75}
                    className="ok-icon"
                    aria-hidden="true"
                  />
                )}
                {i.status === 'failed' && (
                  <AlertCircle
                    size={16}
                    strokeWidth={1.75}
                    className="err-icon"
                    aria-hidden="true"
                  />
                )}
                <span className="truncate grow" title={i.name}>
                  {i.name}
                </span>
                <span className="small muted tabular">
                  {i.status === 'done'
                    ? t('Done')
                    : i.status === 'failed'
                      ? t('Failed')
                      : i.status === 'paused'
                        ? t('Paused at {pct}%', { pct })
                        : i.status === 'finishing'
                          ? t('Finishing…')
                          : `${pct}%`}
                </span>
                {i.status === 'uploading' && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => pause(i.key)}
                    aria-label={t('Pause {name}', { name: i.name })}
                  >
                    <Pause size={16} strokeWidth={1.75} />
                  </button>
                )}
                {(i.status === 'paused' || i.status === 'failed') && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => resume(i.key)}
                    aria-label={t('Resume {name}', { name: i.name })}
                  >
                    <Play size={16} strokeWidth={1.75} />
                  </button>
                )}
                {i.status !== 'done' && i.status !== 'finishing' && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => cancel(i.key)}
                    aria-label={t('Cancel {name}', { name: i.name })}
                  >
                    <X size={16} strokeWidth={1.75} />
                  </button>
                )}
              </div>
              {(i.status === 'uploading' || i.status === 'paused') && (
                <div
                  className="progress"
                  role="progressbar"
                  aria-label={t('Upload progress for {name}', { name: i.name })}
                  aria-valuenow={pct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuetext={t('{sent} of {total}', {
                    sent: formatBytes(i.sent),
                    total: formatBytes(i.size),
                  })}
                >
                  <span style={{ width: `${pct}%` }} />
                </div>
              )}
              {i.error && <div className="field-error">{i.error}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
