// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Me } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { Alert, Field, Spinner, useTitle } from '../components/ui';
import { AuthLayout } from './AuthLayout';

export function Register() {
  useTitle(t('Join'));
  const { code = '' } = useParams();
  const signedIn = useStore((s) => s.signedIn);
  const [invite, setInvite] = useState<
    { orgName: string; email: string | null } | null | 'invalid'
  >(null);
  const [form, setForm] = useState({ displayName: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .get<{ orgName: string; email: string | null }>(`/auth/invite/${encodeURIComponent(code)}`)
      .then((r) => {
        setInvite(r);
        if (r.email) setForm((f) => ({ ...f, email: r.email! }));
      })
      .catch(() => setInvite('invalid'));
  }, [code]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ me: Me }>('/auth/register', { ...form, inviteCode: code });
      await signedIn(r.me);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (invite === null)
    return (
      <AuthLayout title={t('Checking your invite')}>
        <Spinner />
      </AuthLayout>
    );
  if (invite === 'invalid')
    return (
      <AuthLayout title={t('This invite has expired')}>
        <p>
          {t(
            'The link may have been used already or revoked. Ask the person who invited you for a new one.',
          )}
        </p>
        <Link to="/login" className="btn btn-block">
          {t('Go to sign in')}
        </Link>
      </AuthLayout>
    );

  return (
    <AuthLayout
      title={t('Join {org}', { org: invite.orgName })}
      subtitle={t('Create your account to start reviewing.')}
    >
      {error && <Alert kind="error">{error}</Alert>}
      <form onSubmit={submit} className="stack">
        <Field
          label={t('Your name')}
          required
          maxLength={80}
          autoComplete="name"
          value={form.displayName}
          onChange={(e) => setForm({ ...form, displayName: e.target.value })}
          autoFocus
        />
        <Field
          label={t('Email')}
          type="email"
          required
          autoComplete="email"
          readOnly={!!invite.email}
          value={form.email}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
        />
        <Field
          label={t('Password')}
          type="password"
          required
          minLength={10}
          autoComplete="new-password"
          hint={t('At least 10 characters.')}
          value={form.password}
          onChange={(e) => setForm({ ...form, password: e.target.value })}
        />
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? t('Creating your account…') : t('Create account')}
        </button>
      </form>
    </AuthLayout>
  );
}
