// SPDX-License-Identifier: AGPL-3.0-only
// Carry-forward (PRD A-7): after uploading a new version, choose what happens to each open
// comment from the previous one. Open comments were already carried (ghosted); this confirms,
// resolves or leaves each behind.
import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CarryItem, User } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { nameOf } from '../lib/directory';
import { plural, t } from '../lib/i18n';
import { useReview } from '../lib/review';
import { Alert, Modal, Spinner } from '../components/ui';

type Action = 'carry' | 'resolve' | 'leave';

export function CarrySheet({
  versionId,
  users,
  onClose,
}: {
  versionId: string;
  users: Record<string, User>;
  onClose: () => void;
}) {
  const [data, setData] = useState<{ fromNumber: number | null; items: CarryItem[] } | null>(null);
  const [choice, setChoice] = useState<Record<string, Action>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ fromNumber: number | null; items: CarryItem[] }>(
        `/versions/${versionId}/carry-forward`,
      )
      .then((d) => {
        setData(d);
        setChoice(
          Object.fromEntries(
            d.items.map((i) => [
              i.thread.id,
              i.thread.status === 'resolved' ? 'resolve' : i.carriedId ? 'carry' : 'leave',
            ]),
          ),
        );
      })
      .catch((e) => setError(errorMessage(e)));
  }, [versionId]);

  async function apply() {
    if (!data) return;
    setBusy(true);
    try {
      await api.post(`/versions/${versionId}/carry-forward`, {
        items: data.items.map((i) => ({
          threadId: i.thread.id,
          action: choice[i.thread.id] ?? 'carry',
        })),
      });
      await useReview.getState().selectVersion(versionId);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const labels: Record<Action, string> = {
    carry: t('Carry to this version'),
    resolve: t('Resolve'),
    leave: t('Leave on v{n}', { n: data?.fromNumber ?? '' }),
  };

  return (
    <Modal
      title={t('Open comments from v{n}', { n: data?.fromNumber ?? '' })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Decide later')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!data || busy}
            onClick={() => void apply()}
          >
            {t('Apply')}
          </button>
        </>
      }
    >
      {error && <Alert kind="error">{error}</Alert>}
      {!data && !error && <Spinner />}
      {data && (
        <div className="stack">
          <p className="muted">
            {plural(
              data.items.length,
              'This comment was still open. It’s been carried to the new version at the same spot; check it’s still right.',
              'These {n} comments were still open. They’ve been carried to the new version at the same spots; check they’re still right.',
            )}
          </p>
          <ul className="carry-list">
            {data.items.map((i) => (
              <li key={i.thread.id}>
                <div className="row">
                  <span className={`pin-badge c-${i.thread.color}`} aria-hidden="true">
                    {i.thread.number}
                  </span>
                  <span className="grow stack-tight">
                    <span className="clamp-2">
                      {i.thread.comments[0]?.body || t('Comment deleted')}
                    </span>
                    <span className="small muted">
                      {t('{name} · page {page}', {
                        name: nameOf(users, i.thread.authorId),
                        page: i.thread.page + 1,
                      })}
                    </span>
                  </span>
                </div>
                {i.positionMayHaveChanged && (
                  <p className="thread-warning small">
                    <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
                    {t('The page changed shape, so the position may have moved.')}
                  </p>
                )}
                <fieldset className="segmented">
                  <legend className="sr-only">
                    {t('What to do with comment {n}', { n: i.thread.number })}
                  </legend>
                  {(['carry', 'resolve', 'leave'] as const).map((a) => (
                    <label key={a} className={choice[i.thread.id] === a ? 'on' : ''}>
                      <input
                        type="radio"
                        name={`carry-${i.thread.id}`}
                        checked={choice[i.thread.id] === a}
                        onChange={() => setChoice({ ...choice, [i.thread.id]: a })}
                      />
                      {labels[a]}
                    </label>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
