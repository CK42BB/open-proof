// SPDX-License-Identifier: AGPL-3.0-only
// Administration: people, invites, organization settings, labels, reviews, retention,
// integrations, import, audit log.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Copy, UserPlus } from 'lucide-react';
import {
  canChangeRole,
  canDeactivate,
  isAdmin,
  type AuditEntry,
  type Invite,
  type OrgSettings,
  type Page,
  type ReviewFocus,
  type Role,
  type User,
} from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { fullTime, relativeTime } from '../lib/format';
import { t } from '../lib/i18n';
import { toast, toastError, useStore } from '../lib/store';
import {
  Alert,
  Avatar,
  copyText,
  EmptyState,
  Field,
  Modal,
  Spinner,
  Switch,
  useTitle,
} from '../components/ui';
import { LoadError, useLoad } from './common';
import { LabelsAdmin } from './LabelsAdmin';
import { GuestsAdmin, OverviewAdmin } from './OverviewAdmin';
import { IntegrationsAdmin } from './IntegrationsAdmin';
import { ImportAdmin } from './import/ImportAdmin';
import { RetentionAdmin, ReviewsAdmin } from './ReviewsAdmin';

export function AdminPage() {
  const me = useStore((s) => s.me)!;
  useTitle(t('Administration'));
  if (!isAdmin(me))
    return (
      <div className="page">
        <EmptyState title={t('Administrators only')}>
          {t('Ask an administrator if you need something changed here.')}
        </EmptyState>
      </div>
    );
  const tab = ({ isActive }: { isActive: boolean }) => (isActive ? 'tab active' : 'tab');
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('Administration')}</h1>
      </header>
      <nav className="tabs" aria-label={t('Administration sections')}>
        <NavLink to="/admin/overview" className={tab}>
          {t('Overview')}
        </NavLink>
        <NavLink to="/admin/people" className={tab}>
          {t('People')}
        </NavLink>
        <NavLink to="/admin/guests" className={tab}>
          {t('Guests')}
        </NavLink>
        <NavLink to="/admin/invites" className={tab}>
          {t('Invites')}
        </NavLink>
        <NavLink to="/admin/organization" className={tab}>
          {t('Organization')}
        </NavLink>
        <NavLink to="/admin/labels" className={tab}>
          {t('Labels')}
        </NavLink>
        <NavLink to="/admin/reviews" className={tab}>
          {t('Reviews')}
        </NavLink>
        <NavLink to="/admin/retention" className={tab}>
          {t('Retention')}
        </NavLink>
        <NavLink to="/admin/integrations" className={tab}>
          {t('Integrations')}
        </NavLink>
        <NavLink to="/admin/import" className={tab}>
          {t('Import')}
        </NavLink>
        <NavLink to="/admin/audit" className={tab}>
          {t('Audit log')}
        </NavLink>
      </nav>
      <Routes>
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<OverviewAdmin />} />
        <Route path="people" element={<People />} />
        <Route path="guests" element={<GuestsAdmin />} />
        <Route path="invites" element={<Invites />} />
        <Route path="organization" element={<Organization />} />
        <Route path="labels" element={<LabelsAdmin />} />
        <Route path="reviews" element={<ReviewsAdmin />} />
        <Route path="retention" element={<RetentionAdmin />} />
        <Route path="integrations" element={<IntegrationsAdmin />} />
        <Route path="import/*" element={<ImportAdmin />} />
        <Route path="audit" element={<Audit />} />
      </Routes>
    </div>
  );
}

const ROLE_LABEL: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  bot: 'Bot',
};

function People() {
  const me = useStore((s) => s.me)!;
  const { data, setData, error, reload } = useLoad<User[]>('/admin/users');
  const update = async (u: User, patch: { role?: Role; deactivated?: boolean }) => {
    try {
      const next = await api.patch<User>(`/admin/users/${u.id}`, patch);
      setData((list) => list?.map((x) => (x.id === u.id ? next : x)) ?? null);
      toast(
        patch.deactivated === undefined
          ? t('Role updated')
          : patch.deactivated
            ? t('{name} was deactivated and signed out', { name: u.displayName })
            : t('{name} can sign in again', { name: u.displayName }),
      );
    } catch (err) {
      toastError(err);
    }
  };
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Spinner label={t('Loading people…')} />;
  return (
    <section className="card" aria-label={t('People')}>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{t('Name')}</th>
            <th scope="col">{t('Role')}</th>
            <th scope="col">{t('Status')}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((u) => {
            const roles = (['owner', 'admin', 'member'] as Role[]).filter(
              (r) => r === u.role || canChangeRole(me, u, r),
            );
            return (
              <tr key={u.id}>
                <td>
                  <div className="row">
                    <Avatar id={u.id} name={u.displayName} size={28} />
                    <div>
                      <div>
                        {u.displayName}
                        {u.id === me.id && <span className="muted"> {t('(you)')}</span>}
                      </div>
                      <div className="muted small">{u.email}</div>
                    </div>
                  </div>
                </td>
                <td>
                  {roles.length > 1 ? (
                    <select
                      aria-label={t('Role for {name}', { name: u.displayName })}
                      value={u.role}
                      onChange={(e) => void update(u, { role: e.target.value as Role })}
                    >
                      {roles.map((r) => (
                        <option key={r} value={r}>
                          {t(ROLE_LABEL[r])}
                        </option>
                      ))}
                    </select>
                  ) : (
                    t(ROLE_LABEL[u.role])
                  )}
                </td>
                <td>
                  {canDeactivate(me, u) ? (
                    <button
                      type="button"
                      className={u.deactivated ? 'btn btn-sm' : 'btn btn-sm btn-danger-text'}
                      onClick={() => void update(u, { deactivated: !u.deactivated })}
                    >
                      {u.deactivated ? t('Reactivate') : t('Deactivate')}
                    </button>
                  ) : (
                    <span className="muted">{u.deactivated ? t('Deactivated') : t('Active')}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Invites() {
  const { data, error, reload } = useLoad<Invite[]>('/invites');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Invite | null>(null);
  const revoke = async (inv: Invite) => {
    try {
      await api.del(`/invites/${inv.id}`);
      toast(t('Invite revoked'));
      reload();
    } catch (err) {
      toastError(err);
    }
  };
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Spinner label={t('Loading invites…')} />;
  return (
    <section className="card" aria-label={t('Invites')}>
      <div className="row">
        <p className="grow muted">
          {t(
            'Invite links let people create an account. Each link is shown once, so copy it when you create it.',
          )}
        </p>
        <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
          <UserPlus size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Invite people')}
        </button>
      </div>
      {data.length === 0 ? (
        <p className="muted">{t('No open invites.')}</p>
      ) : (
        <ul className="list">
          {data.map((inv) => (
            <li key={inv.id} className="list-row">
              <div className="grow">
                <div>{inv.email ?? t('Anyone with the link')}</div>
                <div className="muted small">
                  {t(ROLE_LABEL[inv.role])} ·{' '}
                  {inv.maxUses
                    ? t('{uses} of {max} used', { uses: inv.uses, max: inv.maxUses })
                    : t('{uses} used', { uses: inv.uses })}
                  {inv.expiresAt && (
                    <>
                      {' '}
                      ·{' '}
                      {t('expires {date}', { date: new Date(inv.expiresAt).toLocaleDateString() })}
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm btn-danger-text"
                onClick={() => void revoke(inv)}
              >
                {t('Revoke')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <CreateInvite
          onClose={() => setCreating(false)}
          onCreated={(inv) => {
            setCreating(false);
            setCreated(inv);
            reload();
          }}
        />
      )}
      {created && (
        <Modal
          title={t('Invite created')}
          onClose={() => setCreated(null)}
          footer={
            <button type="button" className="btn btn-primary" onClick={() => setCreated(null)}>
              {t('Done')}
            </button>
          }
        >
          <p>
            {created.email
              ? t('Send this link to {email}. It works once and expires in 7 days.', {
                  email: created.email,
                })
              : t('Anyone with this link can join until it expires.')}
          </p>
          <div className="secret-box">
            <span className="grow truncate">{created.url}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label={t('Copy link')}
              onClick={() =>
                copyText(created.url!).then((ok) =>
                  toast(
                    ok ? t('Link copied') : t('Copy failed. Select the link and copy it manually.'),
                  ),
                )
              }
            >
              <Copy size={14} strokeWidth={1.75} />
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function CreateInvite({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (i: Invite) => void;
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onCreated(await api.post<Invite>('/invites', { role, ...(email ? { email } : {}) }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t('Invite people')} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        {error && <Alert kind="error">{error}</Alert>}
        <Field
          label={t('Email (optional)')}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          hint={t('Leave empty for a link anyone in your team can use.')}
          autoFocus
        />
        <div className="field">
          <label htmlFor="invite-role">{t('Role')}</label>
          <select
            id="invite-role"
            value={role}
            onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
          >
            <option value="member">{t('Member')}</option>
            <option value="admin">{t('Admin')}</option>
          </select>
        </div>
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {t('Create invite')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Organization() {
  const info = useStore((s) => s.info)!;
  const { data, setData, error, reload } = useLoad<OrgSettings>('/admin/settings');
  const [domains, setDomains] = useState('');
  useEffect(() => {
    if (data) setDomains(data.allowSignupDomains.join(', '));
  }, [data]);
  const save = async (patch: Partial<OrgSettings>) => {
    try {
      setData(await api.patch<OrgSettings>('/admin/settings', patch));
      await useStore.getState().refreshMe();
      useStore.setState((s) => ({
        info: s.info && patch.name ? { ...s.info, orgName: patch.name } : s.info,
      }));
      toast(t('Settings saved'));
    } catch (err) {
      toastError(err);
    }
  };
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Spinner label={t('Loading settings…')} />;
  return (
    <div className="stack">
      <section className="card" aria-labelledby="org-general">
        <h2 id="org-general">{t('General')}</h2>
        <form
          className="stack narrow"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void save({ name: String(f.get('name')), reviewFocus: f.get('focus') as ReviewFocus });
          }}
        >
          <Field
            label={t('Organization name')}
            name="name"
            defaultValue={data.name}
            required
            maxLength={80}
          />
          <div className="field">
            <label htmlFor="focus">{t('What your team reviews most')}</label>
            <select id="focus" name="focus" defaultValue={data.reviewFocus}>
              <option value="images">{t('Images')}</option>
              <option value="documents">{t('Documents')}</option>
              <option value="video">{t('Video and audio')}</option>
              <option value="mixed">{t('A mix')}</option>
            </select>
          </div>
          <div>
            <button className="btn btn-primary">{t('Save')}</button>
          </div>
        </form>
      </section>
      <section className="card" aria-labelledby="org-signin">
        <h2 id="org-signin">{t('Sign-in')}</h2>
        <div className="stack">
          <Switch
            label={t('Require two-factor sign-in')}
            hint={t('Everyone must set up an authenticator app before they can continue.')}
            checked={data.require2fa}
            onChange={(v) => void save({ require2fa: v })}
          />
          <Switch
            label={t('Single sign-on only')}
            hint={
              info.oidc.enabled
                ? t('Turns off password sign-in for everyone except the owner.')
                : t(
                    'Configure OIDC_ISSUER and OIDC_CLIENT_ID on the server to use single sign-on. See the admin guide.',
                  )
            }
            checked={data.ssoOnly}
            disabled={!info.oidc.enabled}
            onChange={(v) => void save({ ssoOnly: v })}
          />
          <form
            className="stack narrow"
            onSubmit={(e) => {
              e.preventDefault();
              void save({
                allowSignupDomains: domains
                  .split(',')
                  .map((d) => d.trim())
                  .filter(Boolean),
              });
            }}
          >
            <Field
              label={t('Allowed email domains for open invites')}
              placeholder="example.com"
              value={domains}
              onChange={(e) => setDomains(e.target.value)}
              hint={t('Comma-separated. Leave empty to allow any domain.')}
            />
            <div>
              <button className="btn">{t('Save domains')}</button>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}

function Audit() {
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const users = useLoad<User[]>('/admin/users').data;
  const load = useCallback(async (after?: string) => {
    setError(null);
    try {
      const page = await api.get<Page<AuditEntry>>(
        `/admin/audit?limit=50${after ? `&cursor=${after}` : ''}`,
      );
      setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);
  const name = (id: string | null) =>
    id ? (users?.find((u) => u.id === id)?.displayName ?? id) : t('System');
  if (error) return <LoadError message={error} retry={() => void load()} />;
  if (!items) return <Spinner label={t('Loading the audit log…')} />;
  return (
    <section className="card" aria-label={t('Audit log')}>
      {items.length === 0 ? (
        <p className="muted">{t('Nothing recorded yet.')}</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('When')}</th>
              <th scope="col">{t('Who')}</th>
              <th scope="col">{t('What')}</th>
              <th scope="col">{t('IP address')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((e) => (
              <tr key={e.id}>
                <td>
                  <time dateTime={e.createdAt} title={fullTime(e.createdAt)}>
                    {relativeTime(e.createdAt)}
                  </time>
                </td>
                <td>{name(e.actorId)}</td>
                <td>
                  <code>{e.action}</code>
                </td>
                <td className="muted">{e.ip ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {cursor && (
        <button type="button" className="btn" onClick={() => void load(cursor)}>
          {t('Load older entries')}
        </button>
      )}
    </section>
  );
}
