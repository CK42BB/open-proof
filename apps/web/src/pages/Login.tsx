// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import type { Me } from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { Alert, Field, useTitle } from '../components/ui';
import { AuthLayout } from './AuthLayout';

export function Login() {
  useTitle(t('Sign in'));
  const info = useStore((s) => s.info)!;
  const signedIn = useStore((s) => s.signedIn);
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<string | null>(params.get('error'));
  const [busy, setBusy] = useState(false);
  const returnTo = params.get('returnTo') ?? '/';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ me: Me }>('/auth/login', {
        email,
        password,
        ...(needTotp ? { totp } : {}),
      });
      await signedIn(r.me);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'totp_required') {
        setNeedTotp(true);
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const sso = `/api/v1/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`;

  return (
    <AuthLayout title={t('Sign in to {org}', { org: info.orgName })}>
      {error && <Alert kind="error">{error}</Alert>}
      {info.oidc.enabled && (
        <a className="btn btn-primary btn-block" href={sso}>
          <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" /> {info.oidc.label}
        </a>
      )}
      {info.oidc.enabled && !info.ssoOnly && <div className="divider">{t('or')}</div>}
      {!info.ssoOnly && (
        <form onSubmit={submit} className="stack">
          {!needTotp ? (
            <>
              <Field
                label={t('Email')}
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoFocus
              />
              <Field
                label={t('Password')}
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </>
          ) : (
            <Field
              label={t('Two-factor code')}
              hint={t(
                'Enter the 6-digit code from your authenticator app, or one of your recovery codes.',
              )}
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={totp}
              onChange={(e) => setTotp(e.target.value)}
              autoFocus
            />
          )}
          <button
            className={info.oidc.enabled ? 'btn btn-block' : 'btn btn-primary btn-block'}
            disabled={busy}
          >
            {busy ? t('Signing in…') : t('Sign in')}
          </button>
        </form>
      )}
      <p className="auth-foot">{t('No account? Ask an administrator for an invite.')}</p>
    </AuthLayout>
  );
}
