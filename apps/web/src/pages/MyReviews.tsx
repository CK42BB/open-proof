// SPDX-License-Identifier: AGPL-3.0-only
// My reviews (PRD Q-1): proofs waiting for my decision, overdue first, then by due date.
// The server already orders the list; overdue is shown with an icon and a label, not color.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CalendarClock, ClipboardCheck } from 'lucide-react';
import type { MyReview } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useNotifications } from '../lib/notifications';
import { onEvent } from '../lib/realtime';
import { Alert, EmptyState, Spinner, useTitle } from '../components/ui';
import { StatusChip } from '../components/StatusChip';
import '../components/notifications.css';

const ROLE = {
  reviewer: () => t('Reviewer'),
  decision_maker: () => t('Decision maker'),
  viewer: () => t('Viewer'),
};

function dueText(r: MyReview) {
  const due = r.stage.dueAt;
  if (!due) return t('No due date');
  const when = new Date(due).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return r.overdue ? t('Overdue: was due {when}', { when }) : t('Due {when}', { when });
}

export function MyReviews() {
  useTitle(t('My reviews'));
  const [items, setItems] = useState<MyReview[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ items: MyReview[] }>('/me/reviews');
      setItems(r.items);
      setError(null);
      useNotifications.setState({ reviewsWaiting: r.items.length });
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Requests, decisions and new versions change what's waiting: refresh quietly.
  useEffect(
    () =>
      onEvent((ev) => {
        if (
          ev.type === 'notification' ||
          ev.type === 'review.updated' ||
          ev.type === 'decision.created'
        )
          void load();
      }),
    [load],
  );

  const overdue = items?.filter((r) => r.overdue).length ?? 0;

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('My reviews')}</h1>
        {items && items.length > 0 && (
          <p className="muted">
            {plural(
              items.length,
              '{n} proof waiting for your decision',
              '{n} proofs waiting for your decision',
            )}
            {overdue > 0 && ` · ${plural(overdue, '{n} overdue', '{n} overdue')}`}
          </p>
        )}
      </header>
      {error ? (
        <Alert kind="error">
          {error}{' '}
          <button type="button" className="link-btn" onClick={() => void load()}>
            {t('Try again')}
          </button>
        </Alert>
      ) : !items ? (
        <Spinner label={t('Loading your reviews…')} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck size={32} strokeWidth={1.5} aria-hidden="true" />}
          title={t('You’re all caught up')}
          action={
            <Link to="/" className="btn">
              {t('Go to projects')}
            </Link>
          }
        >
          {t('We’ll email you when something needs your decision.')}
        </EmptyState>
      ) : (
        <ul className="review-list">
          {items.map((r) => {
            const thumb = r.proof.currentVersion?.pages[0]?.thumb;
            return (
              <li key={r.proof.id}>
                <Link
                  to={`/proofs/${r.proof.id}`}
                  className={r.overdue ? 'review-row overdue' : 'review-row'}
                >
                  {thumb ? (
                    <img className="review-thumb" src={thumb} alt="" loading="lazy" />
                  ) : (
                    <span className="review-thumb" aria-hidden="true" />
                  )}
                  <span className="review-main">
                    <span className="review-name truncate">{r.proof.name}</span>
                    <span className="review-meta">
                      <span>{r.projectName}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {r.proof.currentVersion
                          ? t('Version {n}', { n: r.proof.currentVersion.number })
                          : ''}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{ROLE[r.role]()}</span>
                      <span aria-hidden="true">·</span>
                      <StatusChip status={r.proof.status} />
                      {r.proof.openThreadCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {plural(
                              r.proof.openThreadCount,
                              '{n} open comment',
                              '{n} open comments',
                            )}
                          </span>
                        </>
                      )}
                    </span>
                  </span>
                  <span
                    className={r.overdue ? 'review-due overdue' : 'review-due'}
                    title={r.stage.dueAt ? fullTime(r.stage.dueAt) : undefined}
                  >
                    {r.overdue ? (
                      <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <CalendarClock size={16} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    {dueText(r)}
                    {!r.stage.dueAt && r.stage.startedAt && (
                      <span className="muted">
                        {' '}
                        · {t('asked {when}', { when: relativeTime(r.stage.startedAt) })}
                      </span>
                    )}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
