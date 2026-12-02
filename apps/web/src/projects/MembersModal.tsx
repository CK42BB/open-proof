// SPDX-License-Identifier: AGPL-3.0-only
// Project members and their roles. Managers add, change and remove people.
import { useState } from 'react';
import { X } from 'lucide-react';
import {
  canManageProject,
  PROJECT_ROLES,
  type Project,
  type ProjectMember,
  type ProjectRole,
} from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { useDirectory, nameOf } from '../lib/directory';
import { t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { useStore } from '../lib/store';
import { Alert, Avatar, Modal } from '../components/ui';

const roleLabel = (r: ProjectRole) =>
  r === 'manager' ? t('Manager') : r === 'contributor' ? t('Contributor') : t('Viewer');
const roleHint = (r: ProjectRole) =>
  r === 'manager'
    ? t('Manages people and settings, uploads and comments')
    : r === 'contributor'
      ? t('Uploads, comments and resolves')
      : t('Views and downloads only');

export function MembersModal({
  project,
  members,
  onClose,
}: {
  project: Project;
  members: ProjectMember[];
  onClose: () => void;
}) {
  const me = useStore((s) => s.me)!;
  const users = useDirectory((s) => s.users);
  const [list, setList] = useState(members);
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<ProjectRole>('contributor');
  const [error, setError] = useState<string | null>(null);
  const manage = canManageProject(me, {
    memberRole: project.myRole,
    archived: project.status === 'archived',
  });
  const candidates = Object.values(users).filter(
    (u) => !u.deactivated && !list.some((m) => m.userId === u.id),
  );

  const run = async (fn: () => Promise<ProjectMember[] | undefined>) => {
    setError(null);
    try {
      const next = await fn();
      if (next) setList(next);
      void useProjects.getState().loadProject(project.id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Modal title={t('People in {name}', { name: project.name })} onClose={onClose}>
      <div className="stack">
        {error && <Alert kind="error">{error}</Alert>}
        <p className="small muted">{t('Organization owners and admins can open every project.')}</p>
        <ul className="list">
          {list.map((m) => (
            <li key={m.userId} className="list-row">
              <Avatar id={m.userId} name={nameOf(users, m.userId)} size={28} />
              <span className="grow truncate">{nameOf(users, m.userId)}</span>
              {manage ? (
                <select
                  aria-label={t('Role for {name}', { name: nameOf(users, m.userId) })}
                  value={m.role}
                  onChange={(e) =>
                    void run(() =>
                      api.patch<ProjectMember[]>(`/projects/${project.id}/members/${m.userId}`, {
                        role: e.target.value,
                      }),
                    )
                  }
                >
                  {PROJECT_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r)}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="small muted">{roleLabel(m.role)}</span>
              )}
              {(manage || m.userId === me.id) && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={
                    m.userId === me.id
                      ? t('Leave this project')
                      : t('Remove {name}', { name: nameOf(users, m.userId) })
                  }
                  onClick={() =>
                    void run(async () => {
                      await api.del(`/projects/${project.id}/members/${m.userId}`);
                      return list.filter((x) => x.userId !== m.userId);
                    })
                  }
                >
                  <X size={16} strokeWidth={1.75} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {manage && (
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              if (userId)
                void run(async () => {
                  const r = await api.post<ProjectMember[]>(`/projects/${project.id}/members`, {
                    userId,
                    role,
                  });
                  setUserId('');
                  return r;
                });
            }}
          >
            <select
              aria-label={t('Person to add')}
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              className="grow"
            >
              <option value="">
                {candidates.length ? t('Choose a person…') : t('Everyone is already here')}
              </option>
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.email})
                </option>
              ))}
            </select>
            <select
              aria-label={t('Role')}
              value={role}
              onChange={(e) => setRole(e.target.value as ProjectRole)}
              title={roleHint(role)}
            >
              {PROJECT_ROLES.map((r) => (
                <option key={r} value={r}>
                  {roleLabel(r)}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn-primary" disabled={!userId}>
              {t('Add')}
            </button>
          </form>
        )}
        {manage && <p className="small muted">{roleHint(role)}</p>}
      </div>
    </Modal>
  );
}
