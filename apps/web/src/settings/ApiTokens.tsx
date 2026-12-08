// SPDX-License-Identifier: AGPL-3.0-only
// Personal API tokens (PRD §6.12): for scripts and the CLI. Scoped, expiring, shown once.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound } from 'lucide-react';
import { API_SCOPES, isAdmin, type ApiScope, type ApiToken } from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { fullTime, relativeTime } from '../lib/format';
import { t } from '../lib/i18n';
import { toast, toastError, useStore } from '../lib/store';
import { ConfirmDialog, copyText, Field, Modal, Spinner } from '../components/ui';

export const SCOPE_LABELS: Record<ApiScope, () => string> = {
  'proofs:read': () => t('See projects, proofs and versions'),
  'proofs:write': () => t('Upload proofs and versions'),
  'comments:write': () => t('Comment and resolve comments'),
  'decisions:read': () => t('See decisions and certificates'),
  'decisions:write': () => t('Record decisions'),
  admin: () => t('Administration'),
};

export function ScopeList({ scopes }: { scopes: readonly ApiScope[] }) {
  return (
    <span className="row wrap gap-1 inline-row">
      {scopes.map((s) => (
        <span key={s} className="tag">
          {s}
          <span className="sr-only"> ({SCOPE_LABELS[s]()})</span>
        </span>
      ))}
    </span>
  );
}

/** Shows a token (or secret) once, with a copy button. */
export function SecretOnce({
  value,
  onClose,
  title,
}: {
  value: string;
  onClose: () => void;
  title: string;
}) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {t('Done')}
        </button>
      }
    >
      <p>{t('Copy it now. It isn’t shown again; if you lose it, create a new one.')}</p>
      <div className="secret-box row">
        <code className="grow code-line">{value}</code>
        <button
          type="button"
          className="btn btn-sm"
          autoFocus
          onClick={async () =>
            toast(
              (await copyText(value))
                ? t('Copied')
                : t('Couldn’t copy. Select the text and copy it.'),
            )
          }
        >
          <Copy size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Copy')}
        </button>
      </div>
    </Modal>
  );
}

export function TokenForm({
  scopes,
  onSubmit,
  onCancel,
}: {
  scopes: readonly ApiScope[];
  onSubmit: (b: {
    name: string;
    scopes: ApiScope[];
    expiresInDays: number | null;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<ApiScope[]>(['proofs:read']);
  const [days, setDays] = useState('90');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!chosen.length) return setError(t('Choose at least one permission.'));
    setBusy(true);
    try {
      await onSubmit({
        name,
        scopes: chosen,
        expiresInDays: days === 'never' ? null : Number(days),
      });
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('New API token')}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button type="submit" form="token-form" className="btn btn-primary" disabled={busy}>
            {t('Create token')}
          </button>
        </>
      }
    >
      <form id="token-form" className="stack" onSubmit={submit}>
        <Field
          label={t('Name')}
          hint={t('What uses it, for example “Build server”.')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={80}
          autoFocus
        />
        <fieldset className="stack-tight">
          <legend>{t('What it can do')}</legend>
          {scopes.map((s) => (
            <label key={s} className="row">
              <input
                type="checkbox"
                checked={chosen.includes(s)}
                onChange={(e) =>
                  setChosen((c) => (e.target.checked ? [...c, s] : c.filter((x) => x !== s)))
                }
              />
              <span>
                {SCOPE_LABELS[s]()} <code className="muted small">{s}</code>
              </span>
            </label>
          ))}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </fieldset>
        <label className="field">
          <span>{t('Expires')}</span>
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="30">{t('In 30 days')}</option>
            <option value="90">{t('In 90 days')}</option>
            <option value="365">{t('In a year')}</option>
            <option value="never">{t('Never')}</option>
          </select>
        </label>
      </form>
    </Modal>
  );
}

export function TokenRows({
  tokens,
  onRevoke,
}: {
  tokens: ApiToken[];
  onRevoke: (tk: ApiToken) => void;
}) {
  return (
    <ul className="list">
      {tokens.map((tk) => (
        <li key={tk.id} className="list-row">
          <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
          <div className="grow">
            <div className="truncate">{tk.name}</div>
            <div className="muted small">
              <ScopeList scopes={tk.scopes} /> ·{' '}
              {tk.lastUsedAt ? (
                <time dateTime={tk.lastUsedAt} title={fullTime(tk.lastUsedAt)}>
                  {t('used {when}', { when: relativeTime(tk.lastUsedAt) })}
                </time>
              ) : (
                t('never used')
              )}{' '}
              ·{' '}
              {tk.expiresAt ? (
                <time dateTime={tk.expiresAt} title={fullTime(tk.expiresAt)}>
                  {t('expires {when}', { when: fullTime(tk.expiresAt) })}
                </time>
              ) : (
                t('doesn’t expire')
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onRevoke(tk)}
            aria-label={t('Revoke {name}', { name: tk.name })}
          >
            {t('Revoke')}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ApiTokens() {
  const me = useStore((s) => s.me)!;
  const [list, setList] = useState<ApiToken[] | null>(null);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiToken | null>(null);
  const load = useCallback(() => {
    setError(false);
    api.get<ApiToken[]>('/tokens').then(setList, () => setError(true));
  }, []);
  useEffect(load, [load]);
  const scopes = API_SCOPES.filter((s) => s !== 'admin' || isAdmin(me));
  return (
    <section className="card" id="tokens" aria-labelledby="tokens-h">
      <div className="row">
        <h2 id="tokens-h" className="grow" tabIndex={-1}>
          {t('API tokens')}
        </h2>
        <button type="button" className="btn btn-sm" onClick={() => setCreating(true)}>
          {t('New token')}
        </button>
      </div>
      <p className="muted small">
        {t(
          'For scripts and the command-line tool. A token acts as you, limited to what you choose. Some things, like changing your account, need you to sign in.',
        )}
      </p>
      {error ? (
        <p>
          {t('Couldn’t load your tokens.')}{' '}
          <button type="button" className="link-btn" onClick={load}>
            {t('Try again')}
          </button>
        </p>
      ) : !list ? (
        <Spinner label={t('Loading tokens…')} />
      ) : list.length ? (
        <TokenRows tokens={list} onRevoke={setRevoking} />
      ) : (
        <p className="muted">{t('You have no tokens.')}</p>
      )}
      {creating && (
        <TokenForm
          scopes={scopes}
          onCancel={() => setCreating(false)}
          onSubmit={async (body) => {
            const tk = await api.post<ApiToken>('/tokens', body);
            setCreating(false);
            setShown(tk.token ?? null);
            load();
          }}
        />
      )}
      {shown && (
        <SecretOnce title={t('Your new token')} value={shown} onClose={() => setShown(null)} />
      )}
      {revoking && (
        <ConfirmDialog
          title={t('Revoke {name}?', { name: revoking.name })}
          confirmLabel={t('Revoke token')}
          onCancel={() => setRevoking(null)}
          onConfirm={async () => {
            try {
              await api.del(`/tokens/${revoking.id}`);
              toast(t('Token revoked'));
              load();
            } catch (err) {
              toastError(err);
            } finally {
              setRevoking(null);
              requestAnimationFrame(() => document.getElementById('tokens-h')?.focus());
            }
          }}
        >
          {t('Anything using it stops working right away. This can’t be undone.')}
        </ConfirmDialog>
      )}
    </section>
  );
}
