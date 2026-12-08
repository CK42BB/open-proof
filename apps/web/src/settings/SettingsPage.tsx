// SPDX-License-Identifier: AGPL-3.0-only
// Your account: profile, appearance, notifications, password, two-factor sign-in, sessions,
// API tokens.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Monitor } from 'lucide-react';
import type { Me, Session, UserPreferences } from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { relativeTime, fullTime } from '../lib/format';
import { t } from '../lib/i18n';
import { applyPreferences } from '../lib/theme';
import { toast, toastError, useStore } from '../lib/store';
import { Field, Spinner, Switch, useTitle } from '../components/ui';
import { disablePush, enablePush, pushState, type PushState } from '../lib/push';
import { TwoFactorSetup } from './TwoFactorSetup';
import { ApiTokens } from './ApiTokens';

export function SettingsPage() {
  useTitle(t('Your account'));
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('Your account')}</h1>
      </header>
      <Profile />
      <Appearance />
      <Notifications />
      <Security />
      <Sessions />
      <ApiTokens />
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

const DELAYS = [
  { value: 0, label: () => t('Right away') },
  { value: 15, label: () => t('After 15 minutes') },
  { value: 30, label: () => t('After 30 minutes') },
  { value: 60, label: () => t('After 1 hour') },
  { value: 240, label: () => t('After 4 hours') },
  { value: 1440, label: () => t('Once a day') },
];

/** Email, quiet hours and push on this device (PRD N-2, N-3, N-4). */
function Notifications() {
  const me = useStore((s) => s.me)!;
  const p = me.preferences;
  const [push, setPush] = useState<PushState | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [quiet, setQuiet] = useState(p.quietHours);

  useEffect(() => {
    void pushState()
      .then(setPush)
      .catch(() => setPush('unsupported'));
  }, []);
  // The emailed settings link lands here (/settings#notifications or /settings/notifications).
  useEffect(() => {
    if (location.hash === '#notifications' || location.pathname.endsWith('/notifications'))
      document.getElementById('notifications')?.scrollIntoView();
  }, []);

  const save = async (patch: Partial<UserPreferences>) => {
    try {
      useStore.setState({ me: await api.patch<Me>('/me', { preferences: patch }) });
    } catch (err) {
      toastError(err);
    }
  };
  const togglePush = async (on: boolean) => {
    setPushBusy(true);
    try {
      const next = on ? await enablePush() : await disablePush();
      setPush(next);
      if (on && next === 'denied')
        toast(
          t('Your browser blocked notifications. Allow them in the site settings, then try again.'),
          'error',
        );
    } catch (err) {
      toastError(err);
    } finally {
      setPushBusy(false);
    }
  };
  const quietValid = /^\d\d:\d\d$/.test(quiet.start) && /^\d\d:\d\d$/.test(quiet.end);

  return (
    <section
      className="card"
      id="notifications"
      aria-labelledby="notifications-title"
      tabIndex={-1}
    >
      <h2 id="notifications-title">{t('Notifications')}</h2>
      <div className="stack narrow">
        <Switch
          label={t('Email me')}
          hint={t(
            'Review requests and mentions arrive at once. Everything else comes in one digest email.',
          )}
          checked={p.emailNotifications}
          onChange={(v) => void save({ emailNotifications: v })}
        />
        <div className="field">
          <label htmlFor="digest-delay">{t('Send the digest')}</label>
          <select
            id="digest-delay"
            value={p.emailDelayMinutes}
            disabled={!p.emailNotifications}
            onChange={(e) => void save({ emailDelayMinutes: Number(e.target.value) })}
            aria-describedby="digest-delay-hint"
          >
            {DELAYS.some((d) => d.value === p.emailDelayMinutes) ? null : (
              <option value={p.emailDelayMinutes}>
                {t('After {n} minutes', { n: p.emailDelayMinutes })}
              </option>
            )}
            {DELAYS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label()}
              </option>
            ))}
          </select>
          <div id="digest-delay-hint" className="field-hint">
            {t('We skip anything you’ve already read in the app.')}
          </div>
        </div>
        <Switch
          label={t('Quiet hours')}
          hint={t('No email or device notifications during these hours, in your timezone ({tz}).', {
            tz: me.timezone,
          })}
          checked={quiet.enabled}
          onChange={(v) => {
            const next = { ...quiet, enabled: v };
            setQuiet(next);
            void save({ quietHours: next });
          }}
        />
        {quiet.enabled && (
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              if (quietValid)
                void save({ quietHours: quiet }).then(() => toast(t('Quiet hours saved')));
            }}
          >
            <div className="field">
              <label htmlFor="quiet-start">{t('From')}</label>
              <input
                id="quiet-start"
                type="time"
                value={quiet.start}
                onChange={(e) => setQuiet({ ...quiet, start: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="quiet-end">{t('Until')}</label>
              <input
                id="quiet-end"
                type="time"
                value={quiet.end}
                onChange={(e) => setQuiet({ ...quiet, end: e.target.value })}
              />
            </div>
            <div className="field">
              <button className="btn" disabled={!quietValid}>
                {t('Save quiet hours')}
              </button>
            </div>
          </form>
        )}
        <div>
          <h3 className="small">{t('Notifications on this device')}</h3>
          {push === null ? (
            <Spinner label={t('Checking this browser…')} />
          ) : push === 'server_off' ? (
            <p className="small muted">
              {t(
                'Notifications on devices aren’t turned on for this server. Your administrator can turn them on.',
              )}
            </p>
          ) : push === 'unsupported' ? (
            <p className="small muted">
              {t(
                'This browser can’t show notifications from here. On a phone, add this site to your home screen first.',
              )}
            </p>
          ) : (
            <Switch
              label={t('Show notifications on this device')}
              hint={
                push === 'denied'
                  ? t(
                      'Your browser blocks notifications for this site. Allow them in the site settings, then turn this on.',
                    )
                  : t(
                      'Only when you aren’t looking at the app. Each device you use is set up separately.',
                    )
              }
              checked={push === 'on'}
              disabled={pushBusy || push === 'denied'}
              onChange={(v) => void togglePush(v)}
            />
          )}
        </div>
      </div>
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
        <div className="field">
          <label htmlFor="time-display">{t('Video times')}</label>
          <select
            id="time-display"
            value={me.preferences.timeDisplay ?? 'timecode'}
            onChange={(e) => set({ timeDisplay: e.target.value as UserPreferences['timeDisplay'] })}
          >
            <option value="timecode">{t('Timecode (00:00:12:05)')}</option>
            <option value="frames">{t('Frame numbers')}</option>
            <option value="seconds">{t('Seconds')}</option>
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
