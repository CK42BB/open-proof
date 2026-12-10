// SPDX-License-Identifier: AGPL-3.0-only
// Home: your projects, with the workspace checklist for admins until it's done.
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Archive, CheckCircle2, Circle, FolderOpen, Plus } from 'lucide-react';
import { canCreateProject, isAdmin, type Project } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { dueLabel, fromDateInput, fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { useStore } from '../lib/store';
import { Alert, EmptyState, Field, Modal, Spinner, useTitle } from '../components/ui';
import { FirstReview } from './FirstReview';
import './projects.css';

export function ProjectsHome() {
  useTitle(t('Projects'));
  const me = useStore((s) => s.me)!;
  const info = useStore((s) => s.info)!;
  const { projects, loadProjects } = useProjects();
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    loadProjects().catch((e) => setError(errorMessage(e)));
  }, [loadProjects]);

  const steps = isAdmin(me)
    ? [
        { done: me.totpEnabled, label: t('Turn on two-factor sign-in'), to: '/settings#security' },
        { done: false, label: t('Invite your team'), to: '/admin/invites' },
        { done: info.oidc.enabled, label: t('Connect single sign-on'), to: '/admin/organization' },
      ]
    : [];
  const active = projects?.filter((p) => p.status === 'active') ?? [];
  const archived = projects?.filter((p) => p.status === 'archived') ?? [];
  const canCreate = canCreateProject(me);

  return (
    <div className="page page-wide">
      <header className="page-head row">
        <h1 className="grow" tabIndex={-1}>
          {t('Projects')}
        </h1>
        {canCreate && (
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('New project')}
          </button>
        )}
      </header>

      {canCreate && <FirstReview />}

      {steps.some((s) => !s.done) && (
        <section className="card" aria-labelledby="getting-started">
          <h2 id="getting-started">{t('Get your workspace ready')}</h2>
          <ul className="checklist">
            {steps.map((s) => (
              <li key={s.to} className={s.done ? 'done' : undefined}>
                {s.done ? (
                  <CheckCircle2 size={18} strokeWidth={1.75} aria-label={t('Done')} />
                ) : (
                  <Circle size={18} strokeWidth={1.75} aria-label={t('Not done')} />
                )}
                <Link to={s.to}>{s.label}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {error && (
        <Alert kind="error">
          {error}{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => loadProjects().then(() => setError(null))}
          >
            {t('Try again')}
          </button>
        </Alert>
      )}
      {!projects && !error && <Spinner label={t('Loading projects…')} />}
      {projects && active.length === 0 && (
        <EmptyState
          icon={<FolderOpen size={32} strokeWidth={1.5} />}
          title={t('Start your first project')}
          action={
            canCreate ? (
              <div className="stack-tight center">
                <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
                  {t('New project')}
                </button>
                {isAdmin(me) && (
                  // PRD B-6: existing work can come in from an export or another review service.
                  <Link to="/admin/import" className="link-btn">
                    {t('Or import your existing projects')}
                  </Link>
                )}
              </div>
            ) : undefined
          }
        >
          {canCreate
            ? t(
                'A project holds the work for one client or campaign. Upload files to it, then collect feedback.',
              )
            : t('When someone adds you to a project, it shows up here.')}
          {!canCreate && (
            <p>
              <Link to="/reviews">{t('See what’s waiting for your review')}</Link>
            </p>
          )}
        </EmptyState>
      )}
      {active.length > 0 && <ProjectGrid projects={active} />}
      {archived.length > 0 && (
        <section className="stack">
          <button
            type="button"
            className="link-btn row"
            aria-expanded={showArchived}
            onClick={() => setShowArchived(!showArchived)}
          >
            <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
            {plural(archived.length, '{n} archived project', '{n} archived projects')}
          </button>
          {showArchived && <ProjectGrid projects={archived} />}
        </section>
      )}
      {creating && <NewProjectModal onClose={() => setCreating(false)} />}
    </div>
  );
}

function ProjectGrid({ projects }: { projects: Project[] }) {
  return (
    <ul className="project-grid">
      {projects.map((p) => (
        <li key={p.id}>
          <Link to={`/projects/${p.id}`} className="project-card">
            <span className="project-name">{p.name}</span>
            {p.client && <span className="small">{p.client}</span>}
            {p.description && <span className="small muted clamp-2">{p.description}</span>}
            <span className="small muted row wrap">
              <span>{plural(p.proofCount, '{n} proof', '{n} proofs')}</span>
              <span aria-hidden="true">·</span>
              <span>{plural(p.memberCount, '{n} person', '{n} people')}</span>
              {p.status === 'archived' && <span className="tag">{t('Archived')}</span>}
              {p.dueAt && p.status === 'active' && (
                <span className={Date.parse(p.dueAt) < Date.now() ? 'overdue' : undefined}>
                  {dueLabel(p.dueAt)}
                </span>
              )}
            </span>
            <span className="small muted" title={fullTime(p.createdAt)}>
              {t('Created {when}', { when: relativeTime(p.createdAt) })}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function NewProjectModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [client, setClient] = useState('');
  const [due, setDue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const p = await api.post<Project>('/projects', {
        name,
        description,
        client,
        dueAt: fromDateInput(due),
      });
      useProjects.getState().upsertProject(p);
      onClose();
      navigate(`/projects/${p.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <Modal
      title={t('New project')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="submit"
            form="new-project"
            className="btn btn-primary"
            disabled={busy || !name.trim()}
          >
            {t('Create project')}
          </button>
        </>
      }
    >
      <form id="new-project" className="stack" onSubmit={submit}>
        {error && <Alert kind="error">{error}</Alert>}
        <Field
          label={t('Name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={120}
          autoFocus
          placeholder={t('Spring campaign')}
        />
        <Field
          label={t('Client (optional)')}
          value={client}
          onChange={(e) => setClient(e.target.value)}
          maxLength={120}
          hint={t('Who it’s for: a client, a brand or a department.')}
        />
        <Field
          label={t('Due (optional)')}
          type="date"
          value={due}
          onChange={(e) => setDue(e.target.value)}
        />
        <Field
          label={t('Description (optional)')}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={4000}
          hint={t('Who it’s for and what’s in it.')}
        />
      </form>
    </Modal>
  );
}
