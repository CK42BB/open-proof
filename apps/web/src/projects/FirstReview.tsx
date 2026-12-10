// SPDX-License-Identifier: AGPL-3.0-only
// "Your first review" checklist (PRD B-3): upload, invite a reviewer (yourself, as a guest, to
// see what clients see), comment, decide. Progress comes from what you've actually done, so it
// can't drift; closing it is remembered on your account.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Circle, X } from 'lucide-react';
import type { FirstReview as Progress, Me } from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { t } from '../lib/i18n';
import { toastError, useStore } from '../lib/store';

export function FirstReview() {
  const me = useStore((s) => s.me)!;
  const [p, setP] = useState<Progress | null>(null);
  useEffect(() => {
    if (me.preferences.firstReviewDismissed) return;
    // A failure only hides the card: it's a guide, not something anyone has to finish.
    api.get<Progress>('/me/first-review').then(setP, () => setP(null));
  }, [me.preferences.firstReviewDismissed]);
  if (me.preferences.firstReviewDismissed || !p) return null;

  const at = p.sampleProofId ? `/proofs/${p.sampleProofId}` : null;
  const steps = [
    {
      done: p.uploaded,
      label: t('Upload a file'),
      hint: at
        ? t('Open the sample banner and choose New version, or drop a file on any project.')
        : t('Create a project, then drop a file on it.'),
    },
    {
      done: p.invited,
      label: t('Invite a reviewer'),
      hint: t('Choose Review and add your own email: you’ll see exactly what a client sees.'),
    },
    {
      done: p.commented,
      label: t('Leave a comment'),
      hint: t('Click anywhere on the artwork and write what should change.'),
    },
    {
      done: p.decided,
      label: t('Record a decision'),
      hint: t('Approve it, or ask for changes, from the decision bar.'),
    },
  ];
  const left = steps.filter((s) => !s.done).length;
  if (!left) return null;

  const close = async () => {
    try {
      useStore.setState({
        me: await api.patch<Me>('/me', { preferences: { firstReviewDismissed: true } }),
      });
      document.querySelector<HTMLElement>('h1')?.focus();
    } catch (err) {
      toastError(err);
    }
  };

  return (
    <section className="card" aria-labelledby="first-review-h">
      <div className="row">
        <h2 id="first-review-h" className="grow">
          {t('Your first review in a minute')}
        </h2>
        <button
          type="button"
          className="icon-btn"
          onClick={close}
          aria-label={t('Close the first-review checklist')}
          title={t('Close')}
        >
          <X size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <p className="muted small">
        {at
          ? t(
              'Try each step on the sample banner. Its client is made up, so nobody else is notified.',
            )
          : t('Four steps to see a whole review, start to finish.')}
      </p>
      <ol className="checklist">
        {steps.map((s) => (
          <li key={s.label} className={s.done ? 'done' : undefined}>
            {s.done ? (
              <CheckCircle2 size={18} strokeWidth={1.75} role="img" aria-label={t('Done')} />
            ) : (
              <Circle size={18} strokeWidth={1.75} role="img" aria-label={t('Not done')} />
            )}
            <span>
              {at && !s.done ? <Link to={at}>{s.label}</Link> : s.label}
              <span className="muted small checklist-hint">{s.hint}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
