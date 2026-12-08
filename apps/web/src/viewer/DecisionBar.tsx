// SPDX-License-Identifier: AGPL-3.0-only
// The decision bar (PRD D-1, D-11, §10 "Guest decision: 1 click + confirm"): sticky under the
// artwork for people asked to decide on the current version. Approving over open comments asks
// first (Appendix B copy). After deciding it says what happens next.
import { useEffect, useId, useRef, useState } from 'react';
import { Ban, CheckCircle2, CircleCheckBig, RotateCcw, ShieldCheck } from 'lucide-react';
import type { Decision, DecisionRecord, ReviewState, Version } from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { plural, t } from '../lib/i18n';
import { useReview } from '../lib/review';
import { Modal } from '../components/ui';

export const DECISION_LABELS: Record<Decision, () => string> = {
  approved: () => t('Approved'),
  approved_with_changes: () => t('Approved with changes'),
  changes_required: () => t('Changes required'),
  not_relevant: () => t('Not relevant'),
};

export const DECISION_ICONS: Record<Decision, typeof CheckCircle2> = {
  approved: CircleCheckBig,
  approved_with_changes: CheckCircle2,
  changes_required: RotateCcw,
  not_relevant: Ban,
};

const ORDER: Decision[] = ['approved', 'approved_with_changes', 'changes_required', 'not_relevant'];

/** Who still has to decide, for the "what happens next" line. */
export function waitingOn(review: ReviewState, meKey: string) {
  return review.participants.filter(
    (p) =>
      (p.role === 'reviewer' || p.role === 'decision_maker') &&
      !p.decision &&
      `${p.person.type}:${p.person.id}` !== meKey,
  );
}

export function nextStepText(review: ReviewState, meKey: string) {
  if (review.status === 'approved' || review.status === 'approved_with_changes')
    return t('The review is complete. The team has been told.');
  if (review.status === 'changes_required')
    return t('The team has been told. You’ll get the next version to review.');
  const waiting = waitingOn(review, meKey);
  if (!waiting.length) return t('The team has been told.');
  if (waiting.length === 1)
    return t('{name} still needs to decide.', { name: waiting[0]!.person.name });
  return plural(
    waiting.length - 1,
    '{name} and {n} other still need to decide.',
    '{name} and {n} others still need to decide.',
    { name: waiting[0]!.person.name },
  );
}

export function DecisionBar({
  review,
  version,
  meKey,
  onNeedsVerification,
  onReviewOpen,
  suggested,
}: {
  /** From a link (the Chat `/proof approve` reply): which decision to offer first. Never sent by itself. */
  suggested?: Decision | null;
  review: ReviewState;
  version: Version;
  meKey: string;
  /** Guests: open the "confirm it's you" sheet. */
  onNeedsVerification: () => void;
  /** "Review open comments" from the guard. */
  onReviewOpen: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [guard, setGuard] = useState<{ decision: Decision; count: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const mine = review.me.decision;
  // Where focus goes after the bar changes shape (the button that was used disappears).
  const [focusTo, setFocusTo] = useState<'decided' | 'buttons' | null>(null);
  const decidedRef = useRef<HTMLElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  const offer = suggested && !mine && !review.me.blocker ? suggested : null;
  const offerId = useId();
  useEffect(() => {
    if (offer) buttonsRef.current?.querySelector<HTMLButtonElement>(`.d-${offer}`)?.focus();
  }, [offer]);
  useEffect(() => {
    if (focusTo === 'decided') decidedRef.current?.focus();
    if (focusTo === 'buttons') buttonsRef.current?.querySelector('button')?.focus();
    if (focusTo) setFocusTo(null);
  }, [focusTo, mine, changing]);

  const send = async (decision: Decision, confirmOpenComments?: number) => {
    setBusy(true);
    setError(null);
    try {
      const d = await api.post<DecisionRecord>(`/proofs/${review.proofId}/decisions`, {
        versionId: version.id,
        decision,
        note,
        ...(confirmOpenComments !== undefined ? { confirmOpenComments } : {}),
      });
      useReview.getState().addDecision(d);
      await useReview.getState().loadReview();
      setGuard(null);
      setNote('');
      setNoteOpen(false);
      setChanging(false);
      useReview
        .getState()
        .say(t('Your decision is recorded: {decision}', { decision: DECISION_LABELS[decision]() }));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'open_comments')
        setGuard({ decision, count: (err.details as { count: number }).count });
      else if (
        err instanceof ApiError &&
        (err.code === 'verify_again' || err.code === 'not_verified')
      )
        onNeedsVerification();
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const blocker = review.me.blocker;
  const needsCode = blocker === 'verify_again' || blocker === 'not_verified';

  if (mine && !changing)
    return (
      <section
        ref={decidedRef}
        tabIndex={-1}
        className="decision-bar decided"
        aria-label={t('Your decision')}
      >
        <ShieldCheck size={18} strokeWidth={1.75} aria-hidden="true" />
        <p className="grow">
          <strong>
            {t('You decided: {decision} on v{n}', {
              decision: DECISION_LABELS[mine](),
              n: version.number,
            })}
          </strong>{' '}
          <span className="muted">{nextStepText(review, meKey)}</span>
        </p>
        {!blocker && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setChanging(true);
              setFocusTo('buttons');
            }}
          >
            {t('Change decision')}
          </button>
        )}
      </section>
    );

  return (
    <section className="decision-bar" aria-labelledby="decision-title">
      <div className="decision-head">
        <h2 id="decision-title" className="decision-title">
          {t('Your decision on v{n}', { n: version.number })}
        </h2>
        {review.stage?.dueAt && (
          <span className="small muted">
            {t('Due {when}', { when: new Date(review.stage.dueAt).toLocaleString() })}
          </span>
        )}
      </div>
      {needsCode ? (
        <div className="row wrap">
          <p className="grow small">
            {blocker === 'not_verified'
              ? t('Confirm your email address to record a decision.')
              : t('It’s been a while: confirm it’s still you before you decide.')}
          </p>
          <button type="button" className="btn btn-primary" onClick={onNeedsVerification}>
            {t('Confirm my email')}
          </button>
        </div>
      ) : (
        <>
          {offer && (
            <p className="small" id={offerId}>
              {t('Confirm your decision: {decision}. Nothing is recorded until you choose.', {
                decision: DECISION_LABELS[offer](),
              })}
            </p>
          )}
          <div
            ref={buttonsRef}
            className="decision-buttons"
            role="group"
            aria-label={t('Decisions')}
          >
            {ORDER.map((d) => {
              const Icon = DECISION_ICONS[d];
              return (
                <button
                  key={d}
                  type="button"
                  className={`btn decision-btn d-${d}${offer === d ? ' btn-primary' : ''}`}
                  aria-describedby={offer === d ? offerId : undefined}
                  disabled={busy}
                  onClick={() => void send(d)}
                >
                  <Icon size={16} strokeWidth={1.75} aria-hidden="true" /> {DECISION_LABELS[d]()}
                </button>
              );
            })}
          </div>
          {noteOpen ? (
            <label className="stack-tight small">
              {t('Note (optional, shown with your decision)')}
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                maxLength={4000}
                autoFocus
              />
            </label>
          ) : (
            <button type="button" className="link-btn small" onClick={() => setNoteOpen(true)}>
              {t('Add a note')}
            </button>
          )}
          {changing && (
            <button
              type="button"
              className="link-btn small"
              onClick={() => {
                setChanging(false);
                setFocusTo('decided');
              }}
            >
              {t('Keep my decision')}
            </button>
          )}
        </>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {guard && (
        <Modal
          title={plural(
            guard.count,
            'There is {n} open comment on this version.',
            'There are {n} open comments on this version.',
          )}
          onClose={() => setGuard(null)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setGuard(null);
                  onReviewOpen();
                }}
              >
                {t('Review open comments')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void send(guard.decision, guard.count)}
              >
                {guard.decision === 'approved'
                  ? t('Approve anyway')
                  : t('Approve with changes anyway')}
              </button>
            </>
          }
        >
          <p>
            {t(
              'Approving now means you accept the version as it is. You can still add comments after approving.',
            )}
          </p>
        </Modal>
      )}
    </section>
  );
}
