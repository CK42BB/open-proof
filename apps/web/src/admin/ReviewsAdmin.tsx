// SPDX-License-Identifier: AGPL-3.0-only
// Administration › Reviews (PRD D-4, D-9): the default workflow template, the default reminder
// schedule, and the workflow templates people saved. Administration › Retention (PRD C-3, C-4,
// §7 Privacy): auto-archive, preview removal, deletion of archived projects, IP truncation.
import { useEffect, useState, type FormEvent } from 'react';
import type { OrgSettings, ReminderPlan, WorkflowTemplate } from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { plural, t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { toast, toastError, useStore } from '../lib/store';
import { parseHoursList, parseWhole, stageSummary } from '../lib/templates';
import { Alert, ConfirmDialog, Field, Spinner, Switch } from '../components/ui';
import { LoadError, useLoad } from './common';

function useSettings() {
  const { data, setData, error, reload } = useLoad<OrgSettings>('/admin/settings');
  const save = async (patch: Partial<OrgSettings>, message = t('Settings saved')) => {
    try {
      setData(await api.patch<OrgSettings>('/admin/settings', patch));
      void useStore
        .getState()
        .refreshMe()
        .catch(() => {});
      toast(message);
      return true;
    } catch (err) {
      toastError(err);
      return false;
    }
  };
  return { data, error, reload, save };
}

export function ReviewsAdmin() {
  const { data, error, reload, save } = useSettings();
  const templates = useLoad<{ items: WorkflowTemplate[] }>('/workflow-templates');
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Spinner label={t('Loading settings…')} />;
  const orgTemplates = (templates.data?.items ?? []).filter((x) => x.scope === 'org');
  return (
    <div className="stack">
      <section className="card" aria-labelledby="rev-default">
        <h2 id="rev-default">{t('Default workflow')}</h2>
        <div className="stack narrow">
          <div className="field">
            <label htmlFor="org-template">{t('Workflow template for new proofs')}</label>
            <select
              id="org-template"
              value={data.defaultTemplateId ?? ''}
              disabled={!templates.data}
              aria-describedby="org-template-hint"
              onChange={(e) => void save({ defaultTemplateId: e.target.value || null })}
            >
              <option value="">{t('None: people set up each review')}</option>
              {orgTemplates.map((tp) => (
                <option key={tp.id} value={tp.id}>
                  {tp.name}
                </option>
              ))}
            </select>
            <div id="org-template-hint" className="field-hint">
              {orgTemplates.length === 0
                ? t(
                    'No templates for everyone yet. When you send a proof for review, save its stages as a template for everyone, then pick it here.',
                  )
                : t(
                    'Applies to new proofs in every project, unless the project picks its own default.',
                  )}
            </div>
          </div>
        </div>
      </section>

      <RemindersForm plan={data.reminders} onSave={(reminders) => save({ reminders })} />

      <TemplatesList
        state={templates}
        orgDefault={data.defaultTemplateId}
        onDefaultRemoved={() => void reload()}
      />
    </div>
  );
}

function RemindersForm({
  plan,
  onSave,
}: {
  plan: ReminderPlan;
  onSave: (p: ReminderPlan) => Promise<boolean>;
}) {
  const [before, setBefore] = useState(plan.beforeHours.join(', '));
  const [atDue, setAtDue] = useState(plan.atDue);
  const [every, setEvery] = useState(String(plan.everyHoursAfter));
  const [escalate, setEscalate] = useState(String(plan.escalateAfterHours));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const beforeHours = parseHoursList(before);
    const everyHoursAfter = parseWhole(every, 0, 24 * 30);
    const escalateAfterHours = parseWhole(escalate, 0, 24 * 90);
    const next: Record<string, string> = {};
    if (!beforeHours || beforeHours.length > 5)
      next.before = t('Enter up to 5 whole numbers of hours, separated by commas, like 24, 4.');
    if (everyHoursAfter === null) next.every = t('Enter a whole number of hours from 0 to 720.');
    if (escalateAfterHours === null)
      next.escalate = t('Enter a whole number of hours from 0 to 2,160.');
    setErrors(next);
    if (Object.keys(next).length) return;
    void onSave({
      beforeHours: beforeHours!,
      atDue,
      everyHoursAfter: everyHoursAfter!,
      escalateAfterHours: escalateAfterHours!,
    });
  };

  return (
    <section className="card" aria-labelledby="rev-reminders">
      <h2 id="rev-reminders">{t('Default reminders')}</h2>
      <p className="muted">
        {t(
          'Reviewers who haven’t decided get these reminders when a review stage has a due date. A stage can set its own. Use 0 to turn a reminder off.',
        )}
      </p>
      <form className="stack narrow" onSubmit={submit} noValidate>
        <Field
          label={t('Remind before the due date (hours)')}
          value={before}
          onChange={(e) => setBefore(e.target.value)}
          inputMode="numeric"
          placeholder="24, 4"
          error={errors.before}
          hint={t('Comma-separated, up to 5. Leave empty for none.')}
        />
        <Switch label={t('Remind on the due date')} checked={atDue} onChange={setAtDue} />
        <Field
          label={t('Then remind every … hours while overdue')}
          value={every}
          onChange={(e) => setEvery(e.target.value)}
          inputMode="numeric"
          error={errors.every}
          hint={t('At most 5 times. 0: don’t repeat.')}
        />
        <Field
          label={t('Tell the owner and project managers after … hours overdue')}
          value={escalate}
          onChange={(e) => setEscalate(e.target.value)}
          inputMode="numeric"
          error={errors.escalate}
          hint={t('0: never.')}
        />
        <div>
          <button className="btn btn-primary">{t('Save reminders')}</button>
        </div>
      </form>
    </section>
  );
}

function TemplatesList({
  state,
  orgDefault,
  onDefaultRemoved,
}: {
  state: ReturnType<typeof useLoad<{ items: WorkflowTemplate[] }>>;
  orgDefault: string | null;
  onDefaultRemoved: () => void;
}) {
  const { data, setData, error, reload } = state;
  const projects = useProjects((s) => s.projects);
  const [deleting, setDeleting] = useState<WorkflowTemplate | null>(null);
  useEffect(() => {
    if (!projects)
      void useProjects
        .getState()
        .loadProjects()
        .catch(() => {});
  }, [projects]);

  const replace = (tp: WorkflowTemplate) =>
    setData((d) => (d ? { items: d.items.map((x) => (x.id === tp.id ? tp : x)) } : d));

  const toggleStart = async (tp: WorkflowTemplate, v: boolean) => {
    try {
      replace(
        await api.patch<WorkflowTemplate>(`/workflow-templates/${tp.id}`, { startOnUpload: v }),
      );
      toast(
        v
          ? t('{name} now starts the review when a proof is ready', { name: tp.name })
          : t('{name} no longer starts the review on upload', { name: tp.name }),
      );
    } catch (err) {
      toastError(err);
    }
  };

  const remove = async (tp: WorkflowTemplate) => {
    setDeleting(null);
    try {
      await api.del(`/workflow-templates/${tp.id}`);
      setData((d) => (d ? { items: d.items.filter((x) => x.id !== tp.id) } : d));
      toast(t('Deleted the template {name}', { name: tp.name }));
      document.getElementById('rev-templates')?.focus();
      if (tp.id === orgDefault) onDefaultRemoved();
    } catch (err) {
      toastError(err);
    }
  };

  const scopeText = (tp: WorkflowTemplate) =>
    tp.scope === 'org'
      ? t('Everyone')
      : t('Project: {name}', {
          name: projects?.find((p) => p.id === tp.projectId)?.name ?? t('a project'),
        });

  return (
    <section className="card" aria-labelledby="rev-templates">
      <h2 id="rev-templates" tabIndex={-1}>
        {t('Workflow templates')}
      </h2>
      <p className="muted">
        {t(
          'Templates are saved from a proof’s review settings. Here you can see them all, choose which start the review on upload, and delete old ones.',
        )}
      </p>
      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Spinner label={t('Loading templates…')} />
      ) : data.items.length === 0 ? (
        <p className="muted">
          {t(
            'No templates yet. When you send a proof for review, save its stages and reviewers as a template to reuse them.',
          )}
        </p>
      ) : (
        <ul className="list">
          {data.items.map((tp) => (
            <li key={tp.id} className="list-row template-row">
              <div className="grow template-main">
                <div>
                  <strong>{tp.name}</strong>
                  {tp.id === orgDefault && <span className="tag">{t('Default')}</span>}
                </div>
                {tp.description && <div className="small muted">{tp.description}</div>}
                <div className="small">
                  {t('{scope} · {stages}', {
                    scope: scopeText(tp),
                    stages: stageSummary(tp.stages),
                  })}
                </div>
                <Switch
                  label={t('Start “{name}” on upload', { name: tp.name })}
                  checked={tp.startOnUpload}
                  disabled={!tp.canEdit}
                  onChange={(v) => void toggleStart(tp, v)}
                />
              </div>
              {tp.canEdit && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger-text"
                  aria-label={t('Delete {name}', { name: tp.name })}
                  onClick={() => setDeleting(tp)}
                >
                  {t('Delete')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title={t('Delete the template {name}?', { name: deleting.name })}
          confirmLabel={t('Delete template')}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void remove(deleting)}
        >
          {deleting.id === orgDefault
            ? t(
                'It’s the default for new proofs; after this, new proofs get no template unless their project picks one. Proofs that already used it keep their stages. This can’t be undone.',
              )
            : t(
                'Projects that use it as their default fall back to the organization’s default. Proofs that already used it keep their stages. This can’t be undone.',
              )}
        </ConfirmDialog>
      )}
    </section>
  );
}

// ----- Retention -----

export function RetentionAdmin() {
  const { data, error, reload, save } = useSettings();
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Spinner label={t('Loading settings…')} />;
  return <RetentionForm settings={data} save={save} />;
}

function RetentionForm({
  settings,
  save,
}: {
  settings: OrgSettings;
  save: (p: Partial<OrgSettings>) => Promise<boolean>;
}) {
  const [archive, setArchive] = useState(String(settings.archiveAfterDays));
  const [purge, setPurge] = useState(String(settings.purgeRenditionsAfterDays));
  const [del, setDel] = useState(String(settings.deleteArchivedAfterDays));
  const [ip, setIp] = useState(String(settings.ipRetentionDays));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<Partial<OrgSettings> | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const MAX = 36_500;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const a = parseWhole(archive, 0, MAX);
    const p = parseWhole(purge, 0, MAX);
    const d = parseWhole(del, 0, MAX);
    const i = parseWhole(ip, 1, MAX);
    const next: Record<string, string> = {};
    const msg = t('Enter a whole number of days from 0 to 36,500.');
    if (a === null) next.archive = msg;
    if (p === null) next.purge = msg;
    if (d === null) next.del = msg;
    if (i === null) next.ip = t('Enter a whole number of days from 1 to 36,500.');
    setErrors(next);
    if (Object.keys(next).length) return;
    const patch: Partial<OrgSettings> = {
      archiveAfterDays: a!,
      purgeRenditionsAfterDays: p!,
      deleteArchivedAfterDays: d!,
      ipRetentionDays: i!,
    };
    // Turning on (or shortening) deletion removes projects for good: confirm first.
    const was = settings.deleteArchivedAfterDays;
    if (d! > 0 && (was === 0 || d! < was)) return setConfirm(patch);
    void apply(patch);
  };
  const apply = async (patch: Partial<OrgSettings>) => {
    setFormError(null);
    const ok = await save(patch);
    if (!ok) setFormError(t('Your changes weren’t saved. Check the numbers and try again.'));
  };

  return (
    <section className="card" aria-labelledby="ret-h">
      <h2 id="ret-h">{t('Retention')}</h2>
      <p className="muted">
        {t(
          'These rules run every hour. Use 0 to turn a rule off. Projects on legal hold are never cleaned up or deleted; set it in a project’s settings.',
        )}
      </p>
      <form className="stack narrow" onSubmit={submit} noValidate>
        {formError && <Alert kind="error">{formError}</Alert>}
        <Field
          label={t('Archive projects after … days with no activity')}
          value={archive}
          onChange={(e) => setArchive(e.target.value)}
          inputMode="numeric"
          error={errors.archive}
          hint={t(
            'Archived projects are read-only and hidden from inboxes. Anyone who manages a project can unarchive it.',
          )}
        />
        <Field
          label={t('Remove previews of projects archived for … days')}
          value={purge}
          onChange={(e) => setPurge(e.target.value)}
          inputMode="numeric"
          error={errors.purge}
          hint={t(
            'Frees disk space. Original files stay, and unarchiving the project prepares the previews again.',
          )}
        />
        <Field
          label={t('Delete projects archived for … days')}
          value={del}
          onChange={(e) => setDel(e.target.value)}
          inputMode="numeric"
          error={errors.del}
          hint={t(
            'Deletes the project for good: every proof, version, comment and decision. This can’t be undone. Off unless you turn it on.',
          )}
        />
        <Field
          label={t('Shorten IP addresses on decision records after … days')}
          value={ip}
          onChange={(e) => setIp(e.target.value)}
          inputMode="numeric"
          error={errors.ip}
          hint={t('Keeps only the network part of the address (privacy). The default is 365 days.')}
        />
        <div>
          <button className="btn btn-primary">{t('Save retention rules')}</button>
        </div>
      </form>
      {confirm && (
        <ConfirmDialog
          title={plural(
            confirm.deleteArchivedAfterDays!,
            'Delete projects archived for {n} day?',
            'Delete projects archived for {n} days?',
          )}
          confirmLabel={t('Turn on deletion')}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const patch = confirm;
            setConfirm(null);
            void apply(patch);
          }}
        >
          {plural(
            confirm.deleteArchivedAfterDays!,
            'Every project that has been archived for {n} day or more, except those on legal hold, will be deleted for good with all its proofs, versions, comments and decisions. The next run is within the hour. This can’t be undone.',
            'Every project that has been archived for {n} days or more, except those on legal hold, will be deleted for good with all its proofs, versions, comments and decisions. The next run is within the hour. This can’t be undone.',
          )}
        </ConfirmDialog>
      )}
    </section>
  );
}
