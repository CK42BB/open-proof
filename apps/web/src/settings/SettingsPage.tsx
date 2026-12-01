// SPDX-License-Identifier: AGPL-3.0-only
// Your account: profile, appearance, password, two-factor sign-in, sessions.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Monitor } from 'lucide-react';
import type { Me, Session, UserPreferences } from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { relativeTime, fullTime } from '../lib/format';
import { t } from '../lib/i18n';
import { applyPreferences } from '../lib/theme';
import { toast, toastError, useStore } from '../lib/store';
import { Field, Spinner, useTitle } from '../components/ui';
import { TwoFactorSetup } from './TwoFactorSetup';

export function SettingsPage() {
  useTitle(t('Your account'));
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('Your account')}</h1>
      </header>
      <Profile />
      <Appearance />
      <Security />
      <Sessions />
    </div>
  );
}

function Profile() {
  const me = useStore((s) => s.me)!;
  const [name, setName] = useState(me.displayName);
  const [tz, setTz] = useState(me.timezone);
  const [busy, setBusy] = useState(false);
  const zones =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : [me.timezone];
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const updated = await api.patch<Me>('/me', { displayName: name, timezone: tz });
      useStore.setState({ me: updated });
      toast(t('Profile saved'));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" aria-labelledby="profile">
      <h2 id="profile">{t('Profile')}</h2>
      <form onSubmit={save} className="stack narrow">
        <Field
          label={t('Name')}
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label={t('Email')}
          value={me.email}
          readOnly
          hint={t('Ask an administrator to change your email.')}
        />
        <div className="field">
          <label htmlFor="tz">{t('Timezone')}</label>
          <select id="tz" value={tz} onChange={(e) => setTz(e.target.value)}>
            {[...new Set(['UTC', ...zones])].map((z) => (
              <option key={z}>{z}</option>
            ))}
          </select>
        </div>
        <div>
          <button className="btn btn-primary" disabled={busy}>
            {t('Save profile')}
          </button>
        </div>
      </form>
    </section>
  );
}

function Appearance() {
  const me = useStore((s) => s.me)!;
  const set = async (patch: Partial<UserPreferences>) => {
    applyPreferences(patch);
    try {
      useStore.setState({ me: await api.patch<Me>('/me', { preferences: patch }) });
    } catch (err) {
      toastError(err);
      applyPreferences(me.preferences);
    }
  };
  return (
    <section className="card" aria-labelledby="appearance">
      <h2 id="appearance">{t('Appearance')}</h2>
      <div className="row wrap">
        <div className="field">
          <label htmlFor="theme">{t('Theme')}</label>
          <select
            id="theme"
            value={me.preferences.theme}
            onChange={(e) => set({ theme: e.target.value as UserPreferences['theme'] })}
          >
            <option value="system">{t('Match my system')}</option>
            <option value="light">{t('Light')}</option>
            <option value="dark">{t('Dark')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="density">{t('Density')}</label>
          <select
            id="density"
            value={me.preferences.density}
            onChange={(e) => set({ density: e.target.value as UserPreferences['density'] })}
          >
            <option value="comfortable">{t('Comfortable')}</option>
            <option value="compact">{t('Compact')}</option>
          </select>
        </div>
      </div>
    </section>
  );
}

function Security() {
  const me = useStore((s) => s.me)!;
  const settings = useStore((s) => s.settings);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [disableCode, setDisableCode] = useState('');

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/auth/password', {
        currentPassword: current || undefined,
        newPassword: next,
      });
      setCurrent('');
      setNext('');
      toast(t('Password changed. Your other sessions were signed out.'));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const disable2fa = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/auth/totp/disable', { code: disableCode });
      setDisableCode('');
      await useStore.getState().refreshMe();
      toast(t('Two-factor sign-in is off.'));
    } catch (err) {
      toastError(err);
    }
  };

  return (
    <section className="card" id="security" aria-labelledby="security-h">
      <h2 id="security-h">{t('Security')}</h2>
      <h3>{me.hasPassword ? t('Change password') : t('Set a password')}</h3>
      <form onSubmit={changePassword} className="stack narrow">
        {me.hasPassword && (
          <Field
            label={t('Current password')}
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        )}
        <Field
          label={t('New password')}
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
          hint={t('At least 10 characters.')}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <div>
          <button className="btn" disabled={busy}>
            {t('Change password')}
          </button>
        </div>
      </form>
      <h3>{t('Two-factor sign-in')}</h3>
      {me.totpEnabled ? (
        settings?.require2fa ? (
          <p className="muted">{t('Two-factor sign-in is on. Your organization requires it.')}</p>
        ) : (
          <form onSubmit={disable2fa} className="stack narrow">
            <p className="muted">
              {t('Two-factor sign-in is on. To turn it off, enter a current code.')}
            </p>
            <Field
              label={t('6-digit code')}
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
            />
            <div>
              <button className="btn btn-danger">{t('Turn off two-factor sign-in')}</button>
            </div>
          </form>
        )
      ) : (
        <TwoFactorSetup onEnabled={() => toast(t('Two-factor sign-in is on.'))} />
      )}
    </section>
  );
}

function Sessions() {
  const [list, setList] = useState<Session[] | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    setError(false);
    api.get<Session[]>('/auth/sessions').then(setList, () => setError(true));
  }, []);
  useEffect(load, [load]);
  const revoke = async (id: string) => {
    try {
      await api.del(`/auth/sessions/${id}`);
      load();
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <section className="card" aria-labelledby="sessions">
      <h2 id="sessions">{t('Where you’re signed in')}</h2>
      {error ? (
        <p>
          {t('Couldn’t load your sessions.')}{' '}
          <button type="button" className="link-btn" onClick={load}>
            {t('Try again')}
          </button>
        </p>
      ) : !list ? (
        <Spinner label={t('Loading sessions…')} />
      ) : (
        <ul className="list">
          {list.map((s) => (
            <li key={s.id} className="list-row">
              <Monitor size={16} strokeWidth={1.75} aria-hidden="true" />
              <div className="grow">
                <div className="truncate">{s.userAgent || t('Unknown device')}</div>
                <div className="muted small">
                  {s.ip} ·{' '}
                  <time dateTime={s.lastSeenAt} title={fullTime(s.lastSeenAt)}>
                    {t('active {when}', { when: relativeTime(s.lastSeenAt) })}
                  </time>
                </div>
              </div>
              {s.current ? (
                <span className="tag">{t('This device')}</span>
              ) : (
                <button type="button" className="btn btn-sm" onClick={() => void revoke(s.id)}>
                  {t('Sign out')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
