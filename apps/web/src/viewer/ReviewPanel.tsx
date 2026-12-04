// SPDX-License-Identifier: AGPL-3.0-only
// The review panel: status, who's reviewing and where each person stands, and the decision
// record with version hashes (PRD D-5, D-7). Managers send for review, add or remove people,
// share, and unlock from here.
import { useEffect, useState } from 'react';
import { Copy, EyeOff, Hourglass, Lock, Send, Share2, UserPlus, X } from 'lucide-react';
import { ruleLabel, type DecisionRecord, type Participant } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useReview } from '../lib/review';
import { toast, toastError } from '../lib/store';
import { Avatar, ConfirmDialog, EmptyState, Modal, Spinner } from '../components/ui';
import { StatusChip } from '../components/StatusChip';
import { DECISION_ICONS, DECISION_LABELS } from './DecisionBar';
import { GuestIdentity } from './GuestIdentity';
import { SendForReview } from './SendForReview';
import { ShareDialog } from './ShareDialog';

const ROLE_LABEL = {
  reviewer: () => t('Reviewer'),
  decision_maker: () => t('Decision maker'),
  viewer: () => t('Viewer'),
};

export function ReviewPanel({ internal }: { internal: boolean }) {
  const review = useReview((s) => s.review);
  const proof = useReview((s) => s.proof);
  const decisions = useReview((s) => s.decisions);
  const [sheet, setSheet] = useState<'send' | 'add' | 'share' | 'unlock' | null>(null);
  const [loadingRecord, setLoadingRecord] = useState(true);
  const [confirmRemove, setConfirmRemove] = useState<Participant | null>(null);

  useEffect(() => {
    setLoadingRecord(true);
    useReview
      .getState()
      .loadDecisions()
      .catch(() => {})
      .finally(() => setLoadingRecord(false));
  }, [proof?.id]);

  if (!review || !proof) return <Spinner label={t('Loading the review…')} />;
  const manage = review.me.canManage;
  const started = !!review.stage && review.stage.status !== 'pending';

  const remove = async (p: Participant) => {
    try {
      await api.del(`/proofs/${proof.id}/participants/${p.person.type}/${p.person.id}`);
      await useReview.getState().loadReview();
      toast(t('{name} was removed from the review', { name: p.person.name }));
      // The row is gone: keep keyboard focus in the list.
      document.getElementById('reviewers-heading')?.focus();
    } catch (err) {
      toastError(err);
    }
  };
  const toggleHidden = async (p: Participant) => {
    try {
      const r = await api.patch<typeof review>(
        `/proofs/${proof.id}/participants/${p.person.type}/${p.person.id}`,
        { visibleToGuests: !p.visibleToGuests },
      );
      useReview.getState().setReview(r);
    } catch (err) {
      toastError(err);
    }
  };

  return (
    <section className="review-panel stack">
      {!internal && <GuestIdentity proofId={proof.id} />}
      <div className="review-summary stack-tight">
        <div className="row wrap">
          <StatusChip status={review.status} />
          {review.lockedAt && (
            <span className="tag">
              <Lock size={12} strokeWidth={1.75} aria-hidden="true" /> {t('Locked')}
            </span>
          )}
        </div>
        {review.stage && started && (
          <p className="small muted">
            {ruleLabel(review.stage.rule, review.stage.quorumN)}
            {review.stage.dueAt &&
              ` · ${t('due {when}', { when: new Date(review.stage.dueAt).toLocaleString() })}`}
          </p>
        )}
        {review.lockedAt && (
          <p className="small">
            {t('Approved and locked on {date}. New comments and versions are paused.', {
              date: new Date(review.lockedAt).toLocaleDateString(),
            })}{' '}
            {manage && (
              <button type="button" className="link-btn" onClick={() => setSheet('unlock')}>
                {t('Unlock')}
              </button>
            )}
          </p>
        )}
      </div>

      {(manage || review.me.canShare) && (
        <div className="row wrap">
          {manage && !review.lockedAt && (
            <button
              type="button"
              className={started ? 'btn btn-sm' : 'btn btn-sm btn-primary'}
              onClick={() => setSheet(started ? 'add' : 'send')}
            >
              {started ? (
                <>
                  <UserPlus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Add reviewers')}
                </>
              ) : (
                <>
                  <Send size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Send for review')}
                </>
              )}
            </button>
          )}
          {manage && started && review.stage?.status === 'complete' && !review.lockedAt && (
            <button type="button" className="btn btn-sm" onClick={() => setSheet('send')}>
              {t('Review again')}
            </button>
          )}
          {review.me.canShare && (
            <button type="button" className="btn btn-sm" onClick={() => setSheet('share')}>
              <Share2 size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Share link')}
            </button>
          )}
        </div>
      )}

      <div className="stack-tight">
        <h2 id="reviewers-heading" className="panel-heading" tabIndex={-1}>
          {t('Reviewers')}
        </h2>
        {review.participants.length === 0 ? (
          <EmptyState title={manage ? t('Nobody is reviewing this yet') : t('No reviewers yet')}>
            {manage
              ? t(
                  'Send it for review and we’ll ask each person for a decision and remind you who’s left.',
                )
              : null}
          </EmptyState>
        ) : (
          <ul className="participants">
            {review.participants.map((p) => {
              const Icon = p.decision ? DECISION_ICONS[p.decision] : Hourglass;
              return (
                <li key={`${p.person.type}:${p.person.id}`} className="participant row">
                  <Avatar
                    id={p.person.id}
                    name={p.person.name}
                    size={28}
                    guest={p.person.type === 'guest'}
                  />
                  <span className="grow stack-tight">
                    <span className="row wrap small">
                      <strong>{p.person.name}</strong>
                      {p.person.type === 'guest' && (
                        <span className="tag tag-guest">{t('Guest')}</span>
                      )}
                      {internal && !p.visibleToGuests && (
                        <span className="tag" title={t('Guests don’t see this person')}>
                          <EyeOff size={12} strokeWidth={1.75} aria-hidden="true" />{' '}
                          {t('Hidden from guests')}
                        </span>
                      )}
                    </span>
                    <span className="small muted">
                      {ROLE_LABEL[p.role]()}
                      {p.person.email ? ` · ${p.person.email}` : ''}
                    </span>
                  </span>
                  <span
                    className={`decision-state small ${p.decision ? `d-${p.decision}` : 'd-waiting'}`}
                  >
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" />{' '}
                    {p.decision
                      ? DECISION_LABELS[p.decision]()
                      : p.role === 'viewer'
                        ? t('Viewing')
                        : started
                          ? t('Waiting')
                          : t('Not asked yet')}
                  </span>
                  {manage && (
                    <span className="row participant-actions">
                      {p.person.type === 'user' && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={
                            p.visibleToGuests
                              ? t('Hide {name} from guests', { name: p.person.name })
                              : t('Show {name} to guests', { name: p.person.name })
                          }
                          aria-pressed={!p.visibleToGuests}
                          onClick={() => void toggleHidden(p)}
                        >
                          <EyeOff size={16} strokeWidth={1.75} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t('Remove {name} from the review', { name: p.person.name })}
                        onClick={() => setConfirmRemove(p)}
                      >
                        <X size={16} strokeWidth={1.75} />
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <DecisionRecordList decisions={decisions} loading={loadingRecord} internal={internal} />

      {(sheet === 'send' || sheet === 'add') && (
        <SendForReview
          proofId={proof.id}
          mode={sheet}
          currentRule={review.stage?.rule}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'share' && <ShareDialog proofId={proof.id} onClose={() => setSheet(null)} />}
      {sheet === 'unlock' && <UnlockDialog proofId={proof.id} onClose={() => setSheet(null)} />}
      {confirmRemove && (
        <ConfirmDialog
          title={t('Remove {name} from the review?', { name: confirmRemove.person.name })}
          confirmLabel={t('Remove')}
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => {
            const p = confirmRemove;
            setConfirmRemove(null);
            void remove(p);
          }}
        >
          {confirmRemove.person.type === 'guest'
            ? t('They lose access to this proof right away. Their comments and decisions stay.')
            : t('They won’t be asked to decide any more. Their comments and decisions stay.')}
        </ConfirmDialog>
      )}
    </section>
  );
}

function DecisionRecordList({
  decisions,
  loading,
  internal,
}: {
  decisions: DecisionRecord[];
  loading: boolean;
  internal: boolean;
}) {
  return (
    <div className="stack-tight">
      <h2 className="panel-heading">{internal ? t('Decision record') : t('Your decisions')}</h2>
      <p className="small muted">
        {t('Every decision is kept with the exact file it was made on (its SHA-256 fingerprint).')}
      </p>
      {loading ? (
        <Spinner label={t('Loading decisions…')} />
      ) : decisions.length === 0 ? (
        <p className="small muted">{t('No decisions yet.')}</p>
      ) : (
        <ol className="decision-record">
          {decisions.map((d) => {
            const Icon = DECISION_ICONS[d.decision];
            return (
              <li key={d.id} className={d.supersededBy ? 'record superseded' : 'record'}>
                <div className="row wrap small">
                  <span className={`decision-state d-${d.decision}`}>
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" />{' '}
                    {DECISION_LABELS[d.decision]()}
                  </span>
                  <strong>{d.name}</strong>
                  <span className="muted">{t('on v{n}', { n: d.versionNumber })}</span>
                  <span className="muted" title={fullTime(d.createdAt)}>
                    {relativeTime(d.createdAt)}
                  </span>
                  {d.supersededBy && (
                    <span className="tag">{t('Replaced by a later decision')}</span>
                  )}
                </div>
                {d.note && <p className="small record-note">{d.note}</p>}
                <dl className="record-meta small muted">
                  <dt>{t('File fingerprint (SHA-256)')}</dt>
                  <dd className="row">
                    <code className="hash" title={d.versionSha256}>
                      {d.versionSha256.slice(0, 16)}…
                    </code>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t('Copy the full fingerprint')}
                      onClick={() =>
                        void navigator.clipboard
                          ?.writeText(d.versionSha256)
                          .then(() => toast(t('Copied')))
                          .catch(() => {})
                      }
                    >
                      <Copy size={14} strokeWidth={1.75} />
                    </button>
                  </dd>
                  <dt>{t('Open comments then')}</dt>
                  <dd>{d.openThreadsCount}</dd>
                  {internal && d.email && (
                    <>
                      <dt>{t('Email')}</dt>
                      <dd>{d.email}</dd>
                    </>
                  )}
                  {internal && d.ip && (
                    <>
                      <dt>{t('IP address')}</dt>
                      <dd>{d.ip}</dd>
                    </>
                  )}
                  <dt>{t('Time (UTC)')}</dt>
                  <dd>{d.createdAt.replace('T', ' ').slice(0, 19)}</dd>
                </dl>
              </li>
            );
          })}
        </ol>
      )}
      {decisions.length > 0 && (
        <p className="small muted">{plural(decisions.length, '{n} entry', '{n} entries')}</p>
      )}
    </div>
  );
}

function UnlockDialog({ proofId, onClose }: { proofId: string; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={t('Unlock this proof?')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !reason.trim()}
            onClick={() => {
              setBusy(true);
              api
                .post(`/proofs/${proofId}/unlock`, { reason })
                .then(() => useReview.getState().loadReview())
                .then(onClose)
                .catch((err) => setError(errorMessage(err)))
                .finally(() => setBusy(false));
            }}
          >
            {t('Unlock')}
          </button>
        </>
      }
    >
      <p>
        {t(
          'Unlocking lets people comment and upload versions again. The reason is kept in the audit log.',
        )}
      </p>
      <label className="stack-tight">
        {t('Reason')}
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={2}
          maxLength={500}
        />
      </label>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
