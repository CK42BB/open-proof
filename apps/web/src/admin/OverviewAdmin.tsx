// SPDX-License-Identifier: AGPL-3.0-only
// Administration → Overview and Guests (PRD C-1): storage, the preview queue, running and late
// reviews at a glance; and everyone outside the organization who reviews here.
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { AdminGuest, AdminOverview, RenderErrorCode } from '@opensuite/proof-shared';
import { formatBytes, fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { renderErrorMessage } from '../lib/renderErrors';
import { EmptyState, Spinner } from '../components/ui';
import { LoadError, useLoad } from './common';

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>
        <span className="stat-value tabular">{value}</span>
        {note && <span className="muted small">{note}</span>}
      </dd>
    </div>
  );
}

export function OverviewAdmin() {
  const { data: o, error, reload } = useLoad<AdminOverview>('/admin/overview');
  if (error) return <LoadError message={error} retry={reload} />;
  if (!o) return <Spinner label={t('Loading the overview…')} />;
  const n = (v: number) => v.toLocaleString();
  const used = o.storage.originalBytes + o.storage.renditionBytes;
  const disk =
    o.storage.totalBytes && o.storage.freeBytes !== null
      ? 1 - o.storage.freeBytes / o.storage.totalBytes
      : null;
  const lowDisk = o.storage.freeBytes !== null && o.storage.freeBytes < 5 * 1024 ** 3;
  const backlog = o.renders.queued > 20;
  return (
    <div className="stack">
      <section className="card" aria-labelledby="ov-work">
        <h2 id="ov-work">{t('Work')}</h2>
        <dl className="stats">
          <Stat label={t('People')} value={n(o.counts.people)} />
          <Stat label={t('Guests')} value={n(o.counts.guests)} />
          <Stat label={t('Projects')} value={n(o.counts.projects)} />
          <Stat
            label={t('Proofs')}
            value={n(o.counts.proofs)}
            note={plural(o.counts.versions, '{n} version', '{n} versions')}
          />
          <Stat label={t('Reviews running')} value={n(o.counts.activeReviews)} />
          <Stat
            label={t('Reviews overdue')}
            value={n(o.counts.overdueReviews)}
            note={o.counts.overdueReviews ? t('Reminders go out automatically') : undefined}
          />
        </dl>
        <p className="small">
          <Link to="/admin/reviews">{t('Review settings and reminders')}</Link>
        </p>
      </section>

      <section className="card" aria-labelledby="ov-storage">
        <h2 id="ov-storage">{t('Storage')}</h2>
        <dl className="stats">
          <Stat label={t('Uploaded files')} value={formatBytes(o.storage.originalBytes)} />
          <Stat label={t('Previews')} value={formatBytes(o.storage.renditionBytes)} />
          <Stat label={t('Total')} value={formatBytes(used)} />
          {o.storage.freeBytes !== null && (
            <Stat
              label={t('Free on this disk')}
              value={formatBytes(o.storage.freeBytes)}
              note={
                o.storage.totalBytes
                  ? t('of {total}', { total: formatBytes(o.storage.totalBytes) })
                  : undefined
              }
            />
          )}
        </dl>
        {disk !== null && (
          <label className="stack-tight small">
            <span>{t('Disk used: {pct}%', { pct: Math.round(disk * 100) })}</span>
            <meter
              className="meter"
              min={0}
              max={1}
              low={0.8}
              high={0.9}
              optimum={0}
              value={disk}
            />
          </label>
        )}
        {o.storage.kind === 's3' && (
          <p className="muted small">
            {t('Files are in object storage; its provider shows how much space is left.')}
          </p>
        )}
        {lowDisk && (
          <p className="thread-warning small">
            <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
            {t(
              'Less than 5 GB is free. Uploads stop when the disk is full: add space, or archive and clean up old projects under Retention.',
            )}
          </p>
        )}
      </section>

      <section className="card" aria-labelledby="ov-previews">
        <h2 id="ov-previews">{t('Previews')}</h2>
        <dl className="stats">
          <Stat label={t('Waiting')} value={n(o.renders.queued)} />
          <Stat label={t('Being made')} value={n(o.renders.running)} />
          <Stat label={t('Made in the last 24 hours')} value={n(o.renders.done24h)} />
          <Stat label={t('Failed in the last 24 hours')} value={n(o.renders.failed24h)} />
          {o.renders.avgSeconds24h !== null && (
            <Stat
              label={t('Average time')}
              value={t('{n} s', { n: o.renders.avgSeconds24h.toLocaleString() })}
            />
          )}
        </dl>
        {backlog ? (
          <p className="thread-warning small">
            <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
            {o.renders.oldestQueuedAt
              ? t(
                  '{n} files are waiting; the oldest since {when}. Previews may be slow for a while.',
                  {
                    n: o.renders.queued,
                    when: relativeTime(o.renders.oldestQueuedAt),
                  },
                )
              : t('{n} files are waiting. Previews may be slow for a while.', {
                  n: o.renders.queued,
                })}
          </p>
        ) : (
          <p className="row small">
            <CheckCircle2 size={16} strokeWidth={1.75} aria-hidden="true" />
            {t('Previews are keeping up.')}
          </p>
        )}
        {o.renders.recentFailures.length > 0 && (
          <>
            <h3>{t('Recent failures')}</h3>
            <ul className="list">
              {o.renders.recentFailures.map((f, i) => (
                <li key={`${f.proofId}-${f.versionNumber}-${i}`} className="list-row-block">
                  <Link to={`/proofs/${f.proofId}`}>
                    {t('{name}, v{n}', { name: f.proofName, n: f.versionNumber })}
                  </Link>
                  <span className="muted small">
                    {' '}
                    · {f.format} · {f.at ? relativeTime(f.at) : ''}
                  </span>
                  <p className="small">{renderErrorMessage(f.error as RenderErrorCode)}</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

export function GuestsAdmin() {
  const { data, error, reload } = useLoad<{ items: AdminGuest[] }>('/admin/guests');
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Spinner label={t('Loading guests…')} />;
  if (!data.items.length)
    return (
      <EmptyState title={t('No guests yet')}>
        {t(
          'Guests are people outside your organization, such as clients. Add one by sending a proof for review to their email address. They don’t need an account.',
        )}
      </EmptyState>
    );
  return (
    <section className="card" aria-labelledby="guests-h">
      <h2 id="guests-h">{plural(data.items.length, '{n} guest', '{n} guests')}</h2>
      <p className="muted small">
        {t('Guests review only the proofs sent to them, and never see internal comments.')}
      </p>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('Name')}</th>
              <th scope="col">{t('Email')}</th>
              <th scope="col">{t('Proofs')}</th>
              <th scope="col">{t('Last seen')}</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((g) => (
              <tr key={g.id}>
                <td>{g.name || t('No name given')}</td>
                <td className="break">
                  {g.email}
                  {g.verified && <span className="sr-only"> ({t('confirmed')})</span>}
                  {g.verified && (
                    <CheckCircle2
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="inline-icon"
                    />
                  )}
                </td>
                <td className="tabular">{g.proofCount}</td>
                <td>
                  {g.lastSeenAt ? (
                    <time dateTime={g.lastSeenAt} title={fullTime(g.lastSeenAt)}>
                      {relativeTime(g.lastSeenAt)}
                    </time>
                  ) : (
                    t('Not yet')
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
