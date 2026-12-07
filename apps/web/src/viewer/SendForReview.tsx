// SPDX-License-Identifier: AGPL-3.0-only
// "Send for review" (PRD §10: ≤ 3 clicks from a ready proof): reviewers (people or emails;
// unknown emails become guests), who decides, a due date, a message. One stage by default; add
// stages for a multi-step approval (PRD D-3), start from a saved template, or save these stages
// as one (D-4). "Change stages" edits a running review. When the server can't send email, the
// sign-in links come back here to copy by hand.
import { useEffect, useState } from 'react';
import { Copy, Plus } from 'lucide-react';
import type { OnNewVersion, ReviewState, WorkflowTemplate } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { useDirectory } from '../lib/directory';
import { t } from '../lib/i18n';
import { useReview } from '../lib/review';
import { toast, useStore } from '../lib/store';
import { Alert, Modal } from '../components/ui';
import {
  draftsFromReview,
  draftsFromTemplate,
  isFixed,
  newStage,
  ReviewerPicker,
  reviewerSpec,
  RuleFields,
  stageSpec,
  stagesProblem,
  StagesEditor,
  type Pick,
  type StageDraft,
} from './StageEditor';

type Links = Array<{ email: string; name: string; url: string }>;

export function SendForReview({
  proofId,
  mode,
  onClose,
}: {
  proofId: string;
  /** send: set up and start; edit: change the stages of a running review; add: more people. */
  mode: 'send' | 'add' | 'edit';
  onClose: () => void;
}) {
  const review = useReview((s) => s.review);
  const proof = useReview((s) => s.proof);
  // The sheet is modal: announcements must come from inside it to be heard.
  const [spoken, setSpoken] = useState({ text: '', n: 0 });
  const say = (text: string) => setSpoken((p) => ({ text, n: p.n + 1 }));
  const [chosenTemplate, setChosenTemplate] = useState('');
  const users = useDirectory((s) => s.users);
  const me = useStore((s) => s.me);
  const emailOn = useStore((s) => s.info?.email ?? false);
  const [stages, setStages] = useState<StageDraft[]>(() =>
    review?.stages.length
      ? // Sending again starts over, so nothing is fixed; changing a running review keeps history.
        draftsFromReview(review).map((s) => (mode === 'send' ? { ...s, status: undefined } : s))
      : [newStage(t('Review'))],
  );
  const [picks, setPicks] = useState<Pick[]>([]);
  const [due, setDue] = useState('');
  const [message, setMessage] = useState('');
  const [allowDownload, setAllowDownload] = useState(false);
  const [onNewVersion, setOnNewVersion] = useState<OnNewVersion>(
    review?.onNewVersion ?? 'restart_stage',
  );
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [saveAs, setSaveAs] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templateScope, setTemplateScope] = useState<'project' | 'org'>('project');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const multi = stages.length > 1;
  const started = stages.some(isFixed);
  const admin = me?.role === 'owner' || me?.role === 'admin';

  useEffect(() => {
    if (mode === 'add' || !proof) return;
    api
      .get<{ items: WorkflowTemplate[] }>(`/workflow-templates?projectId=${proof.projectId}`)
      .then((r) => setTemplates(r.items))
      .catch(() => {});
  }, [mode, proof]);

  const applyTemplate = (id: string) => {
    const tpl = templates.find((x) => x.id === id);
    if (!tpl) return;
    // Stages already under way stay; the template's stages replace the rest.
    setStages([...stages.filter(isFixed), ...draftsFromTemplate(tpl.stages, users)]);
    setOnNewVersion(tpl.onNewVersion);
    say(t('Using the template “{name}”', { name: tpl.name }));
  };

  const problem =
    mode === 'add' ? (picks.length ? null : t('Add someone.')) : stagesProblem(stages);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let r: { review: ReviewState; links: Links };
      if (mode === 'add')
        r = await api.post(`/proofs/${proofId}/participants`, {
          reviewers: picks.map((p) => reviewerSpec(p, allowDownload)),
          message,
        });
      else {
        const body = { onNewVersion, stages: stages.map((s) => stageSpec(s, allowDownload)) };
        r =
          mode === 'edit'
            ? await api.put(`/proofs/${proofId}/workflow`, body)
            : await api.post(`/proofs/${proofId}/review`, {
                ...body,
                dueAt: due ? new Date(due).toISOString() : null,
                message,
              });
        if (saveAs && templateName.trim() && proof)
          await api
            .post('/workflow-templates', {
              name: templateName.trim(),
              projectId: templateScope === 'org' ? null : proof.projectId,
              onNewVersion,
              stages: stages.map((s) => {
                const { id: _id, ...rest } = stageSpec({ ...s, status: undefined }, allowDownload);
                return rest;
              }),
            })
            .then(() => toast(t('Saved the template “{name}”', { name: templateName.trim() })))
            .catch((err) =>
              toast(
                t('The review was saved, but not the template: {reason}', {
                  reason: errorMessage(err),
                }),
              ),
            );
      }
      useReview.getState().setReview(r.review);
      void useReview
        .getState()
        .loadPeople()
        .catch(() => {});
      if (r.links?.length) setLinks(r.links);
      else {
        toast(
          mode === 'send'
            ? t('Sent for review')
            : mode === 'edit'
              ? t('Review stages saved')
              : t('Reviewers added'),
        );
        onClose();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (links)
    return (
      <Modal
        title={t('Copy these review links')}
        onClose={onClose}
        footer={
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('Done')}
          </button>
        }
      >
        <Alert>
          {t(
            'This server can’t send email, so send each person their own link yourself. Links work once and for 7 days. People who sign in this way confirm their email with a code before they decide.',
          )}
        </Alert>
        <ul className="link-list stack-tight">
          {links.map((l) => (
            <li key={l.email} className="row">
              <span className="grow truncate">{l.email}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(l.url)
                    .then(() => toast(t('Link for {email} copied', { email: l.email })))
                    .catch(() => {})
                }
              >
                <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Copy link')}
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    );

  const anyGuest = (mode === 'add' ? picks : stages.flatMap((s) => s.picks)).some((p) => p.guest);
  const first = stages[0]!;
  return (
    <Modal
      title={
        mode === 'send'
          ? t('Send for review')
          : mode === 'edit'
            ? t('Change review stages')
            : t('Add reviewers')
      }
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !!problem}
            aria-describedby={problem ? 'review-sheet-problem' : undefined}
            onClick={() => void submit()}
          >
            {mode === 'send' ? t('Send') : mode === 'edit' ? t('Save') : t('Add')}
          </button>
        </>
      }
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        <span key={spoken.n}>{spoken.text}</span>
      </div>
      <div className="stack">
        {mode === 'add' ? (
          <ReviewerPicker
            label={t('Reviewers')}
            picks={picks}
            exclude={new Set(review?.participants.map((p) => `${p.person.type}:${p.person.id}`))}
            onChange={setPicks}
          />
        ) : (
          <>
            {templates.length > 0 && (
              <div className="row wrap template-pick">
                <label className="stack-tight grow">
                  {t('Start from a template (optional)')}
                  <select
                    value={chosenTemplate}
                    onChange={(e) => setChosenTemplate(e.target.value)}
                  >
                    <option value="">{t('Choose a template…')}</option>
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                        {tpl.scope === 'org' ? '' : ` (${t('this project')})`}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!chosenTemplate}
                  onClick={() => applyTemplate(chosenTemplate)}
                >
                  {t('Use template')}
                </button>
              </div>
            )}
            {multi || started ? (
              <StagesEditor stages={stages} onChange={setStages} say={say} />
            ) : (
              <>
                <ReviewerPicker
                  label={t('Reviewers')}
                  picks={first.picks}
                  exclude={new Set()}
                  onChange={(p) => setStages([{ ...first, picks: p }])}
                />
                <RuleFields stage={first} onChange={(s) => setStages([s])} />
              </>
            )}
            {stages.length < 10 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const n = stages.length + 1;
                  setStages([
                    ...stages.map((s, i) =>
                      i === 0 && !multi && s.name === t('Review')
                        ? { ...s, name: t('Internal') }
                        : s,
                    ),
                    newStage(n === 2 ? t('Client') : t('Stage {n}', { n })),
                  ]);
                  say(t('Added stage {n}', { n }));
                }}
              >
                <Plus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Add a stage')}
              </button>
            )}
            {mode === 'send' && (
              <label className="stack-tight">
                {multi ? t('First stage due (optional)') : t('Due (optional)')}
                <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
              </label>
            )}
          </>
        )}
        {mode !== 'edit' && (
          <label className="stack-tight">
            {t('Message (optional)')}
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder={t('What changed, and what should they look at?')}
            />
          </label>
        )}
        {anyGuest && (
          <label className="row small">
            <input
              type="checkbox"
              checked={allowDownload}
              onChange={(e) => setAllowDownload(e.target.checked)}
            />
            {t('Guests can download the original file')}
          </label>
        )}
        {mode !== 'add' && (
          <details className="sheet-options">
            <summary>{t('More options')}</summary>
            <div className="stack-tight">
              <label className="stack-tight">
                {t('When a new version is uploaded')}
                <select
                  value={onNewVersion}
                  onChange={(e) => setOnNewVersion(e.target.value as OnNewVersion)}
                >
                  <option value="restart_stage">{t('Ask the current stage again')}</option>
                  <option value="restart_all">{t('Start again from the first stage')}</option>
                  <option value="continue">
                    {t('Carry on (earlier decisions stop counting)')}
                  </option>
                </select>
              </label>
              <label className="row small">
                <input
                  type="checkbox"
                  checked={saveAs}
                  onChange={(e) => setSaveAs(e.target.checked)}
                />
                {t('Save these stages as a template')}
              </label>
              {saveAs && (
                <div className="row wrap">
                  <label className="stack-tight grow">
                    {t('Template name')}
                    <input
                      value={templateName}
                      maxLength={80}
                      onChange={(e) => setTemplateName(e.target.value)}
                    />
                  </label>
                  {admin && (
                    <label className="stack-tight">
                      {t('For')}
                      <select
                        value={templateScope}
                        onChange={(e) => setTemplateScope(e.target.value as 'project' | 'org')}
                      >
                        <option value="project">{t('This project')}</option>
                        <option value="org">{t('Everyone')}</option>
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
          </details>
        )}
        {!emailOn && anyGuest && (
          <p className="field-hint">
            {t(
              'Email isn’t set up on this server, so you’ll get a link to send each guest yourself.',
            )}
          </p>
        )}
        {problem && (mode === 'add' ? picks.length > 0 : true) && (
          <p id="review-sheet-problem" className="field-hint">
            {problem}
          </p>
        )}
        {error && <Alert kind="error">{error}</Alert>}
      </div>
    </Modal>
  );
}
