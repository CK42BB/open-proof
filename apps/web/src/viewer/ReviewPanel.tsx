// SPDX-License-Identifier: AGPL-3.0-only
// The review panel: status, the review's stages, who's reviewing and where each person stands,
// and the decision record with version hashes (PRD D-3, D-5, D-7). Managers send for review,
// change stages, start or skip a stage, add or remove people, record a decision someone gave by
// phone or email (D-10), lock and unlock (D-12), share, and make approval certificates (D-8).
// Internal people also see the proof's activity timeline (Q-6).
import { useEffect, useState } from 'react';
import {
  BellRing,
  Copy,
  EyeOff,
  FileCheck2,
  Hourglass,
  ListOrdered,
  Lock,
  PhoneCall,
  Send,
  Share2,
  SkipForward,
  UserPlus,
  X,
} from 'lucide-react';
import {
  ruleLabel,
  type ActivityItem,
  type CertificateRecord,
  type Decision,
  type DecisionRecord,
  type Participant,
  type ReviewStage,
} from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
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
  const [sheet, setSheet] = useState<'send' | 'add' | 'edit' | 'share' | 'unlock' | 'lock' | null>(
    null,
  );
  const [onBehalf, setOnBehalf] = useState<Participant | null>(null);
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
  const started = review.stages.some((s) => s.status !== 'pending');
  const running = review.stages.some((s) => s.status === 'active');
  const multi = review.stages.length > 1;
  const decisionCounts = (stage: ReviewStage) => {
    const ps = review.participants.filter(
      (p) => p.role !== 'viewer' && p.stagePosition === stage.position,
    );
    return { total: ps.length, decided: ps.filter((p) => p.decision).length };
  };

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
        {review.stage && started && !multi && (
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
            {review.me.canUnlock && (
              <button type="button" className="link-btn" onClick={() => setSheet('unlock')}>
                {t('Unlock')}
              </button>
            )}
          </p>
        )}
      </div>

      {(manage || review.me.canShare || review.me.canLock) && (
        <div className="row wrap">
          {manage && !review.lockedAt && (
            <button
              type="button"
              className={running ? 'btn btn-sm' : started ? 'btn btn-sm' : 'btn btn-sm btn-primary'}
              onClick={() => setSheet(running ? 'add' : 'send')}
            >
              {running ? (
                <>
                  <UserPlus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Add reviewers')}
                </>
              ) : started ? (
                <>
                  <Send size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Review again')}
                </>
              ) : (
                <>
                  <Send size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Send for review')}
                </>
              )}
            </button>
          )}
          {manage && running && !review.lockedAt && (
            <button type="button" className="btn btn-sm" onClick={() => setSheet('edit')}>
              <ListOrdered size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Change stages')}
            </button>
          )}
          {review.me.canLock && !review.lockedAt && (
            <button type="button" className="btn btn-sm" onClick={() => setSheet('lock')}>
              <Lock size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Lock')}
            </button>
          )}
          {review.me.canShare && (
            <button type="button" className="btn btn-sm" onClick={() => setSheet('share')}>
              <Share2 size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Share link')}
            </button>
          )}
        </div>
      )}

      {multi && (
        <StageTimeline
          proofId={proof.id}
          stages={review.stages}
          manage={manage && !review.lockedAt}
          counts={decisionCounts}
        />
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
                      {multi && p.role !== 'viewer'
                        ? ` · ${review.stages.find((s) => s.position === p.stagePosition)?.name ?? ''}`
                        : ''}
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
                      {review.me.canDecideOnBehalf &&
                        !p.decision &&
                        p.role !== 'viewer' &&
                        review.stage?.status === 'active' &&
                        p.stagePosition === review.stage.position && (
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={t('Record a decision for {name}', { name: p.person.name })}
                            title={t('Record a decision they gave you by phone or email')}
                            onClick={() => setOnBehalf(p)}
                          >
                            <PhoneCall size={16} strokeWidth={1.75} />
                          </button>
                        )}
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

      {internal && <Certificates proofId={proof.id} />}
      {internal && <Activity proofId={proof.id} />}

      {(sheet === 'send' || sheet === 'add' || sheet === 'edit') && (
        <SendForReview proofId={proof.id} mode={sheet} onClose={() => setSheet(null)} />
      )}
      {sheet === 'lock' && <LockDialog proofId={proof.id} onClose={() => setSheet(null)} />}
      {onBehalf && (
        <OnBehalfDialog
          proofId={proof.id}
          versionId={proof.currentVersion?.id ?? ''}
          person={onBehalf}
          openComments={review.openThreadCount}
          onClose={() => setOnBehalf(null)}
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
                  {d.imported && <span className="tag">{t('Imported')}</span>}
                </div>
                {d.recordedBy && (
                  <p className="small">
                    {t('Recorded by {who} on behalf of {name}', {
                      who: d.recordedBy.name,
                      name: d.name,
                    })}
                    {d.onBehalfReason ? `: ${d.onBehalfReason}` : ''}
                  </p>
                )}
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
                  {d.stageName && (
                    <>
                      <dt>{t('Stage')}</dt>
                      <dd>{d.stageName}</dd>
                    </>
                  )}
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

const STAGE_STATE: Record<ReviewStage['status'], () => string> = {
  pending: () => t('Not started'),
  active: () => t('In progress'),
  complete: () => t('Finished'),
  skipped: () => t('Skipped'),
};

function StageTimeline({
  proofId,
  stages,
  manage,
  counts,
}: {
  proofId: string;
  stages: ReviewStage[];
  manage: boolean;
  counts: (s: ReviewStage) => { total: number; decided: number };
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [skip, setSkip] = useState<ReviewStage | null>(null);
  const say = useReview((s) => s.say);
  /** PRD §10 "Producer chases": remind everyone who hasn't decided, now. */
  const nudge = async (s: ReviewStage) => {
    setBusy(s.id);
    try {
      const r = await api.post<{ reminded: number }>(`/proofs/${proofId}/review/nudge`);
      const msg = plural(r.reminded, 'Reminded {n} reviewer', 'Reminded {n} reviewers');
      toast(msg);
      say(msg);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  };
  const ready = (s: ReviewStage) =>
    s.status === 'pending' &&
    !stages.some((x) => x.status === 'active') &&
    stages
      .filter((x) => x.position < s.position)
      .every(
        (x) =>
          x.status === 'skipped' || (x.status === 'complete' && x.outcome !== 'changes_required'),
      );
  const act = async (s: ReviewStage, what: 'start' | 'skip') => {
    setBusy(s.id);
    try {
      const r = await api.post<{ review?: unknown } & Record<string, unknown>>(
        `/proofs/${proofId}/stages/${s.id}/${what}`,
        what === 'start' ? {} : undefined,
      );
      await useReview.getState().loadReview();
      void r;
      // The button that was pressed is gone now: keep focus on the stage list.
      document.getElementById('stages-heading')?.focus();
      say(
        what === 'start'
          ? t('Started “{stage}”. Its reviewers have been asked.', { stage: s.name })
          : t('Skipped “{stage}”', { stage: s.name }),
      );
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="stack-tight">
      <h2 id="stages-heading" className="panel-heading" tabIndex={-1}>
        {t('Stages')}
      </h2>
      <ol className="stage-timeline">
        {stages.map((s) => {
          const c = counts(s);
          return (
            <li
              key={s.id}
              className={`stage-step s-${s.status}`}
              aria-current={s.status === 'active' ? 'step' : undefined}
            >
              <div className="row wrap small">
                <strong>{s.name}</strong>
                <span className="tag">
                  {STAGE_STATE[s.status]()}
                  {s.outcome ? `: ${DECISION_LABELS[s.outcome as Decision]()}` : ''}
                </span>
              </div>
              <p className="small muted">
                {ruleLabel(s.rule, s.quorumN)}
                {c.total > 0 && ` · ${t('{decided} of {total} decided', c)}`}
                {s.status === 'active' && s.dueAt
                  ? ` · ${t('due {when}', { when: new Date(s.dueAt).toLocaleString() })}`
                  : s.status === 'pending' && s.deadlineHours
                    ? ` · ${t('{n} hours to decide once it starts', { n: s.deadlineHours })}`
                    : ''}
                {s.status === 'pending' && !s.autoStart && ` · ${t('starts when you say')}`}
              </p>
              {manage && (s.status === 'active' || s.status === 'pending') && (
                <div className="row wrap">
                  {ready(s) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy === s.id}
                      onClick={() => void act(s, 'start')}
                    >
                      <Send size={14} strokeWidth={1.75} aria-hidden="true" />{' '}
                      {t('Start “{stage}”', { stage: s.name })}
                    </button>
                  )}
                  {s.status === 'active' && counts(s).decided < counts(s).total && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy === s.id}
                      onClick={() => void nudge(s)}
                    >
                      <BellRing size={14} strokeWidth={1.75} aria-hidden="true" />{' '}
                      {t('Nudge reviewers')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy === s.id}
                    onClick={() => setSkip(s)}
                  >
                    <SkipForward size={14} strokeWidth={1.75} aria-hidden="true" />{' '}
                    {t('Skip “{stage}”', { stage: s.name })}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {skip && (
        <ConfirmDialog
          title={t('Skip “{stage}”?', { stage: skip.name })}
          confirmLabel={t('Skip stage')}
          onCancel={() => setSkip(null)}
          onConfirm={() => {
            const s = skip;
            setSkip(null);
            void act(s, 'skip');
          }}
        >
          {skip.status === 'active'
            ? t(
                'Its reviewers won’t be asked any more, and the next stage starts if it starts on its own. Decisions already made stay in the record.',
              )
            : t('The review will go straight past this stage.')}
        </ConfirmDialog>
      )}
    </div>
  );
}

const DECISION_CHOICES: Decision[] = [
  'approved',
  'approved_with_changes',
  'changes_required',
  'not_relevant',
];

function OnBehalfDialog({
  proofId,
  versionId,
  person,
  openComments,
  onClose,
}: {
  proofId: string;
  versionId: string;
  person: Participant;
  openComments: number;
  onClose: () => void;
}) {
  const [decision, setDecision] = useState<Decision>('approved');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsConfirm =
    openComments > 0 && (decision === 'approved' || decision === 'approved_with_changes');
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/proofs/${proofId}/decisions/on-behalf`, {
        principalType: person.person.type,
        principalId: person.person.id,
        versionId,
        decision,
        note,
        reason,
        ...(needsConfirm && confirm ? { confirmOpenComments: openComments } : {}),
      });
      await Promise.all([useReview.getState().loadReview(), useReview.getState().loadDecisions()]);
      toast(
        t('Recorded {decision} for {name}', {
          decision: DECISION_LABELS[decision](),
          name: person.person.name,
        }),
      );
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'open_comments'
          ? t('Confirm the open comments first.')
          : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('Record a decision for {name}', { name: person.person.name })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !reason.trim() || (needsConfirm && !confirm)}
            onClick={() => void submit()}
          >
            {t('Record decision')}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="small">
          {t(
            'Use this when they told you their decision by phone or email. The record shows that you recorded it, and why.',
          )}
        </p>
        <fieldset className="stack-tight">
          <legend>{t('Their decision')}</legend>
          {DECISION_CHOICES.map((d) => (
            <label key={d} className="row small">
              <input
                type="radio"
                name="on-behalf-decision"
                checked={decision === d}
                onChange={() => setDecision(d)}
              />
              {DECISION_LABELS[d]()}
            </label>
          ))}
        </fieldset>
        <label className="stack-tight">
          {t('How did they tell you? (required)')}
          <input
            required
            aria-required="true"
            value={reason}
            maxLength={500}
            placeholder={t('For example: phone call on Tuesday at 10:15')}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <label className="stack-tight">
          {t('Their note (optional)')}
          <textarea
            value={note}
            rows={2}
            maxLength={4000}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        {needsConfirm && (
          <label className="row small">
            <input
              type="checkbox"
              checked={confirm}
              onChange={(e) => setConfirm(e.target.checked)}
            />
            {plural(
              openComments,
              'There is {n} open comment. They approve anyway.',
              'There are {n} open comments. They approve anyway.',
            )}
          </label>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

function LockDialog({ proofId, onClose }: { proofId: string; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      title={t('Lock this proof?')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              api
                .post(`/proofs/${proofId}/lock`, { reason })
                .then(() => useReview.getState().loadReview())
                .then(() => {
                  toast(t('Locked'));
                  onClose();
                })
                .catch((err) => setError(errorMessage(err)))
                .finally(() => setBusy(false));
            }}
          >
            <Lock size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Lock')}
          </button>
        </>
      }
    >
      <p>
        {t(
          'Nobody can comment, upload a version or decide until a project manager unlocks it. The lock is kept in the audit log.',
        )}
      </p>
      <label className="stack-tight">
        {t('Reason (optional)')}
        <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

interface CertificateSummary {
  id: string;
  versionId: string | null;
  versionNumber: number | null;
  createdAt: string;
  createdBy: { name: string };
}

function Certificates({ proofId }: { proofId: string }) {
  const proof = useReview((s) => s.proof);
  const [items, setItems] = useState<CertificateSummary[] | null>(null);
  const [scope, setScope] = useState<'proof' | 'version'>('proof');
  const [busy, setBusy] = useState(false);
  const load = () =>
    api
      .get<{ items: CertificateSummary[] }>(`/proofs/${proofId}/certificates`)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proofId]);
  const make = async () => {
    setBusy(true);
    try {
      const c = await api.post<CertificateRecord>(`/proofs/${proofId}/certificates`, {
        ...(scope === 'version' && proof?.currentVersion
          ? { versionId: proof.currentVersion.id }
          : {}),
      });
      await load();
      toast(t('Certificate ready'));
      window.location.assign(`/api/v1/certificates/${c.id}/pdf`);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack-tight">
      <h2 className="panel-heading">{t('Approval certificate')}</h2>
      <p className="small muted">
        {t(
          'A PDF of the decisions, stages and file fingerprints, with a link anyone on the team can use to check it against the live record.',
        )}
      </p>
      <div className="row wrap">
        <label className="sr-only" htmlFor="cert-scope">
          {t('What the certificate covers')}
        </label>
        <select
          id="cert-scope"
          value={scope}
          onChange={(e) => setScope(e.target.value as 'proof' | 'version')}
        >
          <option value="proof">{t('All versions')}</option>
          <option value="version">
            {t('Version {n} only', { n: proof?.currentVersion?.number ?? '' })}
          </option>
        </select>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void make()}>
          <FileCheck2 size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Make certificate')}
        </button>
      </div>
      {items && items.length > 0 && (
        <ul className="cert-list small">
          {items.slice(0, 5).map((c) => (
            <li key={c.id} className="row wrap">
              <a href={`/api/v1/certificates/${c.id}/pdf`} download>
                {c.versionNumber ? t('Version {n}', { n: c.versionNumber }) : t('All versions')}
              </a>
              <span className="muted" title={fullTime(c.createdAt)}>
                {relativeTime(c.createdAt)} · {c.createdBy.name}
              </span>
              <a href={`/verify/${c.id}`}>{t('Check')}</a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const ACTIVITY_TEXT: Record<ActivityItem['type'], (a: ActivityItem) => string> = {
  'proof.created': (a) => t('uploaded {file}', { file: String(a.data.file ?? '') }),
  'version.uploaded': (a) => t('uploaded version {n}', { n: String(a.data.version ?? '') }),
  'thread.created': (a) => t('started comment {n}', { n: String(a.data.number ?? '') }),
  'thread.resolved': (a) => t('resolved comment {n}', { n: String(a.data.number ?? '') }),
  'thread.reopened': (a) => t('reopened comment {n}', { n: String(a.data.number ?? '') }),
  'review.started': () => t('sent it for review'),
  'stage.started': (a) => t('“{stage}” started', { stage: String(a.data.stage ?? '') }),
  'stage.completed': (a) =>
    t('“{stage}” finished: {outcome}', {
      stage: String(a.data.stage ?? ''),
      outcome: a.data.outcome ? DECISION_LABELS[a.data.outcome as Decision]() : '',
    }),
  'stage.skipped': (a) => t('skipped “{stage}”', { stage: String(a.data.stage ?? '') }),
  'decision.recorded': (a) =>
    a.data.onBehalf
      ? t('recorded {decision} for {name} on version {n}', {
          decision: DECISION_LABELS[a.data.decision as Decision](),
          name: String(a.data.reviewer ?? ''),
          n: String(a.data.version ?? ''),
        })
      : t('decided {decision} on version {n}', {
          decision: DECISION_LABELS[a.data.decision as Decision](),
          n: String(a.data.version ?? ''),
        }),
  'proof.locked': (a) =>
    a.data.reason === 'approved' ? t('locked it on approval') : t('locked it'),
  'proof.unlocked': () => t('unlocked it'),
  'participant.added': () => t('added a reviewer'),
  'participant.removed': () => t('removed a reviewer'),
  'share.created': () => t('made a share link'),
  'share.revoked': () => t('turned off a share link'),
  'labels.changed': (a) =>
    a.data.labels
      ? t('set labels: {labels}', { labels: String(a.data.labels) })
      : t('removed the labels'),
  'certificate.created': () => t('made an approval certificate'),
  'reminder.sent': (a) => t('Reminders sent for “{stage}”', { stage: String(a.data.stage ?? '') }),
  'reminder.nudged': (a) =>
    plural(Number(a.data.waiting ?? 0), 'reminded {n} reviewer', 'reminded {n} reviewers'),
};

function Activity({ proofId }: { proofId: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = async (before?: string) => {
    setBusy(true);
    try {
      const r = await api.get<{ items: ActivityItem[] }>(
        `/proofs/${proofId}/activity?limit=30${before ? `&before=${before}` : ''}`,
      );
      setItems((prev) => (before ? [...prev, ...r.items] : r.items));
      setMore(r.items.length === 30);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details
      className="activity"
      onToggle={(e) => {
        const o = (e.currentTarget as HTMLDetailsElement).open;
        setOpen(o);
        if (o) void load();
      }}
    >
      <summary className="panel-heading">{t('Activity')}</summary>
      {open && (
        <div className="stack-tight">
          {busy && !items.length ? (
            <Spinner label={t('Loading activity…')} />
          ) : items.length === 0 ? (
            <p className="small muted">{t('Nothing yet.')}</p>
          ) : (
            <ol className="activity-list">
              {items.map((a) => (
                <li key={a.id} className="small">
                  {a.type === 'reminder.sent' || !a.actor ? null : <strong>{a.actor.name} </strong>}
                  {ACTIVITY_TEXT[a.type]?.(a) ?? a.type}{' '}
                  <span className="muted" title={fullTime(a.createdAt)}>
                    {relativeTime(a.createdAt)}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {more && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void load(items.at(-1)?.id)}
            >
              {t('Show older')}
            </button>
          )}
        </div>
      )}
    </details>
  );
}
