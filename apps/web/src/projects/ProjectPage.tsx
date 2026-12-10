// SPDX-License-Identifier: AGPL-3.0-only
// A project: folders, proofs, uploads (button, drag-and-drop, paste) and members.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ChevronRight,
  FileImage,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Share2,
  MessageSquare,
  MoreHorizontal,
  Upload,
  Users,
} from 'lucide-react';
import {
  canEditProjectContent,
  canManageProject,
  type Folder,
  type Label,
  type Project,
  type ProjectMember,
  type Proof,
  type WorkflowTemplate,
} from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { nameOf, useDirectory } from '../lib/directory';
import { dueLabel, fromDateInput, fullTime, relativeTime, toDateInput } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { brand } from '@opensuite/brand';
import { toast, toastError, useStore } from '../lib/store';
import { StatusChip } from '../components/StatusChip';
import { ShareDialog } from '../viewer/ShareDialog';
import '../viewer/review.css';
import { ACCEPT, useUploads } from '../lib/uploads';
import { RenderState } from '../components/RenderState';
import {
  Alert,
  ConfirmDialog,
  EmptyState,
  Field,
  Modal,
  Spinner,
  useTitle,
} from '../components/ui';
import { NotFound } from '../pages/Home';
import { MembersModal } from './MembersModal';
import { LabelChips } from '../components/Labels';
import { sortLabels } from '../lib/labels';
import { templatesForProject } from '../lib/templates';
import { Switch } from '../components/ui';
import { onEvent } from '../lib/realtime';
import { NewVersionDialog } from '../viewer/NewVersionDialog';
import './projects.css';

const access = (p: Project) => ({
  memberRole: p.myRole,
  archived: p.status === 'archived',
});

export function ProjectPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const folderId = params.get('folder');
  const me = useStore((s) => s.me)!;
  const detail = useProjects((s) => s.details[id]);
  const proofs = useProjects((s) => s.proofs[id]);
  const [error, setError] = useState<unknown>(null);
  const [dialog, setDialog] = useState<
    null | 'folder' | 'members' | 'settings' | 'share' | { proof: Proof }
  >(null);
  const [dragging, setDragging] = useState(false);
  const [versionDrop, setVersionDrop] = useState<{ proof: Proof; file: File } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const addUploads = useUploads((s) => s.add);
  const [announce, setAnnounce] = useState({ text: '', n: 0 });

  // One polite region for the page: files finishing (or failing) preparation.
  useEffect(
    () =>
      onEvent((ev) => {
        if (ev.type !== 'render.ready' && ev.type !== 'render.failed') return;
        const proof = useProjects
          .getState()
          .proofs[id]?.find((p) => p.id === ev.data.version.proofId);
        if (!proof) return;
        setAnnounce((a) => ({
          n: a.n + 1,
          text:
            ev.type === 'render.ready'
              ? t('{name} is ready for review', { name: proof.name })
              : t('{name} couldn’t be prepared', { name: proof.name }),
        }));
      }),
    [id],
  );
  useTitle(detail?.project.name ?? t('Project'));

  const load = useCallback(() => {
    setError(null);
    const s = useProjects.getState();
    Promise.all([s.loadProject(id), s.loadProofs(id)]).catch(setError);
  }, [id]);
  useEffect(load, [load]);

  const project = detail?.project;
  const canEdit = project ? canEditProjectContent(me, access(project)) : false;
  const canManage = project ? canManageProject(me, access(project)) : false;

  const folders = useMemo(() => detail?.folders ?? [], [detail]);
  const path = useMemo(() => {
    const out: Folder[] = [];
    let cur = folders.find((f) => f.id === folderId);
    for (let i = 0; cur && i < 50; i++) {
      out.unshift(cur);
      cur = folders.find((f) => f.id === cur!.parentId);
    }
    return out;
  }, [folders, folderId]);
  const childFolders = folders.filter((f) => (f.parentId ?? null) === (folderId ?? null));
  const labelId = params.get('label');
  const inFolder = (proofs ?? []).filter((p) => (p.folderId ?? null) === (folderId ?? null));
  // Labels in use in this project (the filter only offers what can match).
  const usedLabels = useMemo(() => {
    const m = new Map<string, Label>();
    for (const p of proofs ?? []) for (const l of p.labels ?? []) m.set(l.id, l);
    return sortLabels([...m.values()]);
  }, [proofs]);
  const filterLabel = usedLabels.find((l) => l.id === labelId) ?? null;
  const here = labelId
    ? inFolder.filter((p) => (p.labels ?? []).some((l) => l.id === labelId))
    : inFolder;
  const setLabelFilter = (id: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('label', id);
        else next.delete('label');
        return next;
      },
      { replace: true },
    );

  const upload = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      if (!canEdit) return toast(t('You can view this project but not upload to it.'), 'error');
      addUploads(files, { projectId: id, folderId });
    },
    [addUploads, canEdit, folderId, id],
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length && !(e.target as HTMLElement)?.closest('input, textarea')) {
        e.preventDefault();
        upload(files);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [upload]);

  if (error instanceof ApiError && error.status === 404) return <NotFound />;
  if (error)
    return (
      <div className="page">
        <Alert kind="error">
          {errorMessage(error)}{' '}
          <button type="button" className="link-btn" onClick={load}>
            {t('Try again')}
          </button>
        </Alert>
      </div>
    );
  if (!project || !proofs)
    return (
      <div className="page">
        <Spinner label={t('Loading project…')} />
      </div>
    );

  return (
    <div
      className={`page page-wide drop-target${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        if (!canEdit || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        upload([...e.dataTransfer.files]);
      }}
    >
      <nav aria-label={t('Breadcrumb')} className="breadcrumb">
        <Link to="/">{t('Projects')}</Link>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
        {path.length ? (
          <Link to={`/projects/${id}`}>{project.name}</Link>
        ) : (
          <span aria-current="page">{project.name}</span>
        )}
        {path.map((f, i) => (
          <span key={f.id} className="row">
            <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
            {i === path.length - 1 ? (
              <span aria-current="page">{f.name}</span>
            ) : (
              <Link to={`/projects/${id}?folder=${f.id}`}>{f.name}</Link>
            )}
          </span>
        ))}
      </nav>
      <header className="page-head row wrap">
        <div className="grow">
          <h1>{path.at(-1)?.name ?? project.name}</h1>
          {!path.length && project.description && <p className="muted">{project.description}</p>}
        </div>
        {canEdit && folderId && (
          <button type="button" className="btn" onClick={() => setDialog('share')}>
            <Share2 size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Share folder')}
          </button>
        )}
        {canEdit && (
          <>
            <button type="button" className="btn" onClick={() => setDialog('folder')}>
              <FolderPlus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('New folder')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => fileInput.current?.click()}
            >
              <Upload size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Upload files')}
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              onChange={(e) => {
                upload([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </>
        )}
        <button type="button" className="btn" onClick={() => setDialog('members')}>
          <Users size={16} strokeWidth={1.75} aria-hidden="true" />{' '}
          {plural(project.memberCount, '{n} person', '{n} people')}
        </button>
        {canManage && (
          <button
            type="button"
            className="icon-btn"
            aria-label={t('Project settings')}
            onClick={() => setDialog('settings')}
          >
            <MoreHorizontal size={20} strokeWidth={1.75} />
          </button>
        )}
      </header>

      {project.status === 'archived' && (
        <Alert>
          {t('This project is archived. It’s read-only and hidden from inboxes.')}
          {canManage && (
            <>
              {' '}
              <button
                type="button"
                className="link-btn"
                onClick={() =>
                  api
                    .patch<Project>(`/projects/${id}`, { archived: false })
                    .then((p) => useProjects.getState().upsertProject(p))
                    .catch(toastError)
                }
              >
                {t('Unarchive')}
              </button>
            </>
          )}
        </Alert>
      )}

      {childFolders.length > 0 && (
        <ul className="folder-grid" aria-label={t('Folders')}>
          {childFolders.map((f) => {
            const n = proofs.filter((p) => p.folderId === f.id).length;
            return (
              <li key={f.id}>
                <Link to={`/projects/${id}?folder=${f.id}`} className="folder-card">
                  <FolderIcon size={20} strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate grow">{f.name}</span>
                  <span className="small muted">{plural(n, '{n} proof', '{n} proofs')}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {usedLabels.length > 0 && (
        <div className="row wrap proof-filters">
          <label htmlFor="label-filter" className="small">
            {t('Filter by label')}
          </label>
          <select
            id="label-filter"
            value={filterLabel?.id ?? ''}
            onChange={(e) => setLabelFilter(e.target.value)}
          >
            <option value="">{t('All proofs')}</option>
            {usedLabels.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          <span className="small muted" role="status">
            {filterLabel
              ? plural(here.length, '{n} proof with {label}', '{n} proofs with {label}', {
                  label: filterLabel.name,
                })
              : ''}
          </span>
        </div>
      )}

      {labelId && here.length === 0 && inFolder.length > 0 ? (
        <EmptyState
          title={t('No proofs here have this label')}
          action={
            <button type="button" className="btn" onClick={() => setLabelFilter('')}>
              {t('Show all proofs')}
            </button>
          }
        >
          {folderId
            ? t('Try the project’s top level or another folder, or show all proofs.')
            : t('Proofs in folders are filtered inside each folder.')}
        </EmptyState>
      ) : here.length === 0 && childFolders.length === 0 ? (
        <EmptyState
          icon={<Upload size={32} strokeWidth={1.5} />}
          title={folderId ? t('This folder is empty') : t('Upload your first files')}
          action={
            canEdit ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => fileInput.current?.click()}
              >
                {t('Upload files')}
              </button>
            ) : undefined
          }
        >
          {canEdit
            ? t(
                'Drop images, SVGs or PDFs here, paste them, or choose files. Each file becomes a proof your team can comment on.',
              )
            : t('Nothing has been uploaded here yet.')}
        </EmptyState>
      ) : (
        <ul className="proof-grid" aria-label={t('Proofs')}>
          {here.map((p) => (
            <li key={p.id}>
              <ProofCard
                proof={p}
                onEdit={canEdit ? () => setDialog({ proof: p }) : undefined}
                onDropVersion={canEdit ? (file) => setVersionDrop({ proof: p, file }) : undefined}
              />
            </li>
          ))}
        </ul>
      )}
      {dragging && (
        <div className="drop-hint" aria-hidden="true">
          <Upload size={32} strokeWidth={1.5} />
          {t('Drop to upload to {place}', { place: path.at(-1)?.name ?? project.name })}
        </div>
      )}

      <div className="sr-only" aria-live="polite" key={announce.n}>
        {announce.text}
      </div>
      {dialog === 'share' && folderId && (
        <ShareDialog folderId={folderId} onClose={() => setDialog(null)} />
      )}
      {dialog === 'folder' && (
        <NewFolderModal projectId={id} parentId={folderId} onClose={() => setDialog(null)} />
      )}
      {dialog === 'members' && (
        <MembersModal project={project} members={detail.members} onClose={() => setDialog(null)} />
      )}
      {dialog === 'settings' && (
        <ProjectSettingsModal project={project} onClose={() => setDialog(null)} />
      )}
      {dialog && typeof dialog === 'object' && (
        <EditProofModal
          proof={dialog.proof}
          folders={folders}
          members={detail.members}
          onClose={() => setDialog(null)}
        />
      )}
      {folderId && !folders.some((f) => f.id === folderId) && (
        <Alert>
          {t('This folder no longer exists.')}{' '}
          <button type="button" className="link-btn" onClick={() => setParams({})}>
            {t('Go to the project')}
          </button>
        </Alert>
      )}
      {versionDrop && (
        <NewVersionDialog
          file={versionDrop.file}
          proofId={versionDrop.proof.id}
          proofName={versionDrop.proof.name}
          onClose={() => setVersionDrop(null)}
        />
      )}
    </div>
  );
}

function ProofCard({
  proof,
  onEdit,
  onDropVersion,
}: {
  proof: Proof;
  onEdit?: () => void;
  /** Drop a file on a proof to make it the next version (PRD U-3), not a new proof. */
  onDropVersion?: (file: File) => void;
}) {
  const v = proof.currentVersion;
  const thumb = v?.pages[0]?.thumb;
  const Icon = proof.kind === 'pdf' ? FileText : FileImage;
  const [over, setOver] = useState(false);
  return (
    <article
      className={`proof-card${over ? ' drop-version' : ''}`}
      onDragOver={(e) => {
        if (!onDropVersion || proof.lockedAt || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!onDropVersion || proof.lockedAt || !e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        onDropVersion(e.dataTransfer.files[0]!);
      }}
    >
      {over && (
        <span className="drop-version-label" aria-hidden="true">
          {t('Drop to add a new version')}
        </span>
      )}
      <Link to={`/proofs/${proof.id}`} className="proof-thumb" aria-label={proof.name}>
        {thumb ? (
          <img src={thumb} alt="" loading="lazy" />
        ) : (
          <Icon size={32} strokeWidth={1.5} aria-hidden="true" />
        )}
      </Link>
      <div className="proof-meta">
        <div className="row">
          <Link to={`/proofs/${proof.id}`} className="proof-name truncate grow">
            {proof.name}
          </Link>
          {onEdit && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Edit {name}', { name: proof.name })}
              onClick={onEdit}
            >
              <MoreHorizontal size={16} strokeWidth={1.75} />
            </button>
          )}
        </div>
        <div className="row wrap small muted">
          {proof.status !== 'draft' && <StatusChip status={proof.status} size="sm" />}
          {v && <span className="tag">{t('v{n}', { n: v.number })}</span>}
          {proof.openThreadCount > 0 && (
            <span
              className="row"
              title={plural(proof.openThreadCount, '{n} open comment', '{n} open comments')}
            >
              <MessageSquare size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">
                {plural(proof.openThreadCount, '{n} open comment', '{n} open comments')}
              </span>
              <span aria-hidden="true">{proof.openThreadCount}</span>
            </span>
          )}
          {proof.dueAt && proof.status !== 'approved' ? (
            <span className={Date.parse(proof.dueAt) < Date.now() ? 'overdue' : undefined}>
              {dueLabel(proof.dueAt)}
            </span>
          ) : (
            <span title={fullTime(proof.updatedAt)}>{relativeTime(proof.updatedAt)}</span>
          )}
        </div>
        <LabelChips labels={proof.labels ?? []} />
        {v && <RenderState version={v} live={false} />}
      </div>
    </article>
  );
}

function NewFolderModal({
  projectId,
  parentId,
  onClose,
}: {
  projectId: string;
  parentId: string | null;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const f = await api.post<Folder>(`/projects/${projectId}/folders`, { name, parentId });
      useProjects.getState().upsertFolder(f);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <Modal
      title={t('New folder')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="submit"
            form="new-folder"
            className="btn btn-primary"
            disabled={!name.trim()}
          >
            {t('Create folder')}
          </button>
        </>
      }
    >
      <form id="new-folder" onSubmit={submit} className="stack">
        {error && <Alert kind="error">{error}</Alert>}
        <Field
          label={t('Name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          required
          maxLength={120}
        />
      </form>
    </Modal>
  );
}

function EditProofModal({
  proof,
  folders,
  members,
  onClose,
}: {
  proof: Proof;
  folders: Folder[];
  members: ProjectMember[];
  onClose: () => void;
}) {
  const users = useDirectory((s) => s.users);
  const [name, setName] = useState(proof.name);
  const [description, setDescription] = useState(proof.description);
  const [due, setDue] = useState(toDateInput(proof.dueAt));
  const [ownerId, setOwnerId] = useState(proof.ownerId);
  const [folderId, setFolderId] = useState(proof.folderId ?? '');
  // Who can own it: the project's members, plus the current owner (kept even if they left).
  const owners = [...new Set([proof.ownerId, ...members.map((m) => m.userId)])]
    .filter((id) => users[id]?.role !== 'bot')
    .sort((a, b) => nameOf(users, a).localeCompare(nameOf(users, b)));
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const p = await api.patch<Proof>(`/proofs/${proof.id}`, {
        name,
        description,
        dueAt: fromDateInput(due),
        folderId: folderId || null,
        ...(ownerId !== proof.ownerId ? { ownerId } : {}),
      });
      useProjects.getState().upsertProof(p);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  async function remove() {
    try {
      await api.del(`/proofs/${proof.id}`);
      useProjects.getState().removeProof(proof.projectId, proof.id);
      toast(t('Deleted {name}', { name: proof.name }));
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <Modal
      title={t('Edit proof')}
      onClose={onClose}
      footer={
        confirm ? (
          <>
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              {t('Keep it')}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void remove()}>
              {t('Delete proof')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-danger-text" onClick={() => setConfirm(true)}>
              {t('Delete…')}
            </button>
            <span className="grow" />
            <button type="button" className="btn" onClick={onClose}>
              {t('Cancel')}
            </button>
            <button
              type="submit"
              form="edit-proof"
              className="btn btn-primary"
              disabled={!name.trim()}
            >
              {t('Save')}
            </button>
          </>
        )
      }
    >
      {confirm ? (
        <Alert kind="error">
          {plural(
            proof.versionCount,
            'Delete {name}? Its {n} version and every comment will be removed. This can’t be undone.',
            'Delete {name}? All {n} versions and every comment will be removed. This can’t be undone.',
            { name: proof.name },
          )}
        </Alert>
      ) : (
        <form id="edit-proof" onSubmit={save} className="stack">
          {error && <Alert kind="error">{error}</Alert>}
          <Field
            label={t('Name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
          />
          <Field
            label={t('Description (optional)')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={4000}
          />
          <div className="field">
            <label htmlFor="proof-owner">{t('Owner')}</label>
            <select id="proof-owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              {owners.map((id) => (
                <option key={id} value={id}>
                  {nameOf(users, id)}
                </option>
              ))}
            </select>
          </div>
          <Field
            label={t('Due (optional)')}
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
          <div className="field">
            <label htmlFor="proof-folder">{t('Folder')}</label>
            <select
              id="proof-folder"
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
            >
              <option value="">{t('Top level')}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ProjectSettingsModal({ project, onClose }: { project: Project; onClose: () => void }) {
  const orgAdmin = useStore((s) => !!s.me && (s.me.role === 'owner' || s.me.role === 'admin'));
  const [chatUrl, setChatUrl] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const navigate = useNavigate();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [client, setClient] = useState(project.client);
  const [due, setDue] = useState(toDateInput(project.dueAt));
  const [templateId, setTemplateId] = useState(project.defaultTemplateId ?? '');
  const [templates, setTemplates] = useState<WorkflowTemplate[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<{ items: WorkflowTemplate[] }>(`/workflow-templates?projectId=${project.id}`)
      .then((r) => setTemplates(templatesForProject(r.items, project.id)))
      .catch(() => setTemplates([]));
  }, [project.id]);
  const patch = async (body: Record<string, unknown>, close = true) => {
    try {
      const p = await api.patch<Project>(`/projects/${project.id}`, body);
      useProjects.getState().upsertProject(p);
      if (close) onClose();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };
  async function remove() {
    try {
      await api.del(`/projects/${project.id}`);
      useProjects.getState().removeProject(project.id);
      toast(t('Deleted {name}', { name: project.name }));
      navigate('/');
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <Modal
      title={t('Project settings')}
      onClose={onClose}
      footer={
        confirm ? (
          <>
            <button type="button" className="btn" onClick={() => setConfirm(false)}>
              {t('Keep it')}
            </button>
            <button type="button" className="btn btn-danger" onClick={() => void remove()}>
              {t('Delete project')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-danger-text" onClick={() => setConfirm(true)}>
              {t('Delete…')}
            </button>
            <span className="grow" />
            <button
              type="button"
              className="btn"
              onClick={() => void patch({ archived: project.status !== 'archived' })}
            >
              <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
              {project.status === 'archived' ? t('Unarchive') : t('Archive')}
            </button>
            <button
              type="submit"
              form="project-settings"
              className="btn btn-primary"
              disabled={!name.trim()}
            >
              {t('Save')}
            </button>
          </>
        )
      }
    >
      {confirm ? (
        <Alert kind="error">
          {plural(
            project.proofCount,
            'Delete {name}? Its {n} proof and every version and comment will be removed. This can’t be undone.',
            'Delete {name}? All {n} proofs with every version and comment will be removed. This can’t be undone.',
            { name: project.name },
          )}
        </Alert>
      ) : (
        <form
          id="project-settings"
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void patch({
              name,
              description,
              client,
              dueAt: fromDateInput(due),
              ...((project.defaultTemplateId ?? '') !== templateId
                ? { defaultTemplateId: templateId || null }
                : {}),
            });
          }}
        >
          {error && <Alert kind="error">{error}</Alert>}
          <Field
            label={t('Name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
          />
          <Field
            label={t('Description')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={4000}
          />
          <Field
            label={t('Client')}
            value={client}
            onChange={(e) => setClient(e.target.value)}
            maxLength={120}
          />
          <Field
            label={t('Due')}
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
          <div className="field">
            <label htmlFor="project-template">{t('Default workflow for new proofs')}</label>
            <select
              id="project-template"
              value={templateId}
              disabled={!templates}
              aria-describedby="project-template-hint"
              onChange={(e) => setTemplateId(e.target.value)}
            >
              <option value="">{t('The organization’s default')}</option>
              {templates?.map((tp) => (
                <option key={tp.id} value={tp.id}>
                  {tp.scope === 'org'
                    ? t('{name} (everyone)', { name: tp.name })
                    : t('{name} (this project)', { name: tp.name })}
                </option>
              ))}
            </select>
            <div id="project-template-hint" className="field-hint">
              {templates && templates.length === 0
                ? t(
                    'No workflow templates yet. Save one from a proof’s review settings when you send it for review.',
                  )
                : t(
                    'New proofs here get this template’s stages and reviewers. Proofs already uploaded keep theirs.',
                  )}
            </div>
          </div>
          <p className="small muted">
            {t(
              'Archiving makes the project read-only and hides it from inboxes. You can unarchive it at any time.',
            )}
          </p>
          {orgAdmin && (
            <Switch
              label={t('Legal hold')}
              hint={t(
                'While on, retention never removes this project’s previews or deletes it, even when it’s archived. Only administrators can change this.',
              )}
              checked={project.legalHold}
              onChange={(v) =>
                void patch({ legalHold: v }, false).then(
                  (ok) => ok && toast(v ? t('Legal hold is on') : t('Legal hold is off')),
                )
              }
            />
          )}
          {orgAdmin && (
            <fieldset className="stack-tight">
              <legend>{t('Post to {chat}', { chat: brand.products.chat.name })}</legend>
              <p className="small muted">
                {project.chatConnected
                  ? t('Review requests, changes and approvals are posted to a Chat channel.')
                  : t(
                      'Paste a Chat channel’s incoming-webhook URL to post review requests, changes and approvals there.',
                    )}
              </p>
              <div className="row">
                <input
                  aria-label={t('Chat webhook URL')}
                  type="url"
                  className="grow"
                  value={chatUrl}
                  placeholder={
                    project.chatConnected
                      ? t('Connected. Paste a new URL to change it.')
                      : 'https://'
                  }
                  onChange={(e) => setChatUrl(e.target.value)}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={!chatUrl}
                  onClick={() => void patch({ chatWebhookUrl: chatUrl }).then(() => setChatUrl(''))}
                >
                  {t('Connect')}
                </button>
                {project.chatConnected && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void patch({ chatWebhookUrl: '' })}
                  >
                    {t('Disconnect')}
                  </button>
                )}
              </div>
              {confirmDisconnect && (
                <ConfirmDialog
                  title={t('Disconnect {name} from Chat?', { name: project.name })}
                  confirmLabel={t('Disconnect')}
                  onCancel={() => setConfirmDisconnect(false)}
                  onConfirm={() => {
                    setConfirmDisconnect(false);
                    void patch({ chatWebhookUrl: '' });
                  }}
                >
                  {t(
                    'Review requests and approvals stop posting to the channel. You can connect it again with the webhook URL.',
                  )}
                </ConfirmDialog>
              )}
            </fieldset>
          )}
        </form>
      )}
    </Modal>
  );
}
