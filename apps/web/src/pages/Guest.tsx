// SPDX-License-Identifier: AGPL-3.0-only
// Guest entry points (PRD §10 "Guest first comment < 60 s"): a review link opens the proof
// directly (no landing page), a share link asks only what it must (password, then nothing
// until the visitor comments or decides). The code in /r/<proof>#k=<code> lives in the URL
// fragment, so it never reaches server logs; it's removed from the address bar at once.
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FileImage } from 'lucide-react';
import type { Proof } from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../lib/api';
import { useGuest } from '../lib/guest';
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { Alert, EmptyState, Field, Spinner, useTitle } from '../components/ui';
import { StatusChip } from '../components/StatusChip';
import { AuthLayout } from './AuthLayout';
import '../projects/projects.css';

function PrivacyNote() {
  const url = useStore((s) => s.info?.privacyNoticeUrl);
  return (
    <p className="small muted">
      {t('We keep your name, email and comments for this review.')}{' '}
      {url ? (
        <a href={url} target="_blank" rel="noreferrer">
          {t('Privacy notice')}
        </a>
      ) : null}
    </p>
  );
}

/** "Ask for your own invitation": the proof owner is told; the answer never says if it exists. */
export function RequestAccess({ proofId }: { proofId: string }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  if (state === 'sent')
    return (
      <Alert kind="success">{t('Thanks. We’ve asked the team to send you an invitation.')}</Alert>
    );
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        setState('busy');
        api
          .post('/guest/request-access', { proofId, name, email, note })
          .then(() => setState('sent'))
          .catch((err) => {
            setError(errorMessage(err));
            setState('idle');
          });
      }}
    >
      <h2 className="h3">{t('Ask for your own invitation')}</h2>
      <Field
        label={t('Your name')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
      />
      <Field
        label={t('Your email')}
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      <label className="stack-tight">
        {t('Note (optional)')}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          maxLength={1000}
        />
      </label>
      {error && <Alert kind="error">{error}</Alert>}
      <button type="submit" className="btn btn-primary" disabled={state === 'busy'}>
        {t('Send request')}
      </button>
    </form>
  );
}

/** /r/:proofId#k=<code>: sign in with a review link and open the proof. */
export function RedeemPage() {
  const { proofId = '' } = useParams();
  const me = useStore((s) => s.me);
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useTitle(t('Opening the review'));

  useEffect(() => {
    if (me || started.current) return;
    started.current = true;
    const code = new URLSearchParams(window.location.hash.slice(1)).get('k');
    // Keep the code out of the address bar, history and any later Referer.
    if (window.location.hash) history.replaceState(null, '', window.location.pathname);
    const go = async () => {
      if (code) {
        try {
          const id = await useGuest.getState().redeem(code);
          return navigate(`/proofs/${id}`, { replace: true });
        } catch (err) {
          // Already signed in on this device? Then the link isn't needed.
          const g = await useGuest.getState().load();
          if (g?.proofIds.includes(proofId))
            return navigate(`/proofs/${proofId}`, { replace: true });
          return setError(errorMessage(err));
        }
      }
      const g = await useGuest.getState().load();
      if (g?.proofIds.includes(proofId)) return navigate(`/proofs/${proofId}`, { replace: true });
      setError(t('Open the review link from your email to continue.'));
    };
    void go();
  }, [me, proofId, navigate]);

  if (me) return <Navigate to={`/proofs/${proofId}`} replace />;
  if (!error)
    return (
      <main className="boot">
        <Spinner label={t('Opening the review…')} />
      </main>
    );
  return (
    <AuthLayout title={t('This link can’t open the review')}>
      <Alert kind="error">{error}</Alert>
      <RequestAccess proofId={proofId} />
      <PrivacyNote />
    </AuthLayout>
  );
}

/** /s/:token: a share link, with its password if it has one. */
export function SharePage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const tried = useRef(false);
  useTitle(t('Shared with you'));

  const open = async (pw?: string) => {
    setBusy(true);
    setError(null);
    try {
      const ids = await useGuest.getState().openShare(token, pw);
      if (ids.length === 1) navigate(`/proofs/${ids[0]}`, { replace: true });
      else navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'password_required') setNeedsPassword(true);
      else if (err instanceof ApiError && err.code === 'link_inactive') setGone(true);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (tried.current) return;
    tried.current = true;
    void open();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (gone)
    return (
      <AuthLayout title={t('This link is no longer active')}>
        <p>{t('Ask the person who shared it for a new link.')}</p>
      </AuthLayout>
    );
  if (!needsPassword && !error)
    return (
      <main className="boot">
        <Spinner label={t('Opening…')} />
      </main>
    );
  return (
    <AuthLayout title={t('Enter the password')}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void open(password);
        }}
      >
        <p>{t('The person who shared this protected it with a password.')}</p>
        <Field
          label={t('Password')}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          required
        />
        {error && <Alert kind="error">{error}</Alert>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !password}>
          {t('Open')}
        </button>
        <PrivacyNote />
      </form>
    </AuthLayout>
  );
}

/** A guest with several proofs: the list, newest activity first. */
export function GuestHome() {
  const guest = useGuest((s) => s.me);
  const [items, setItems] = useState<Proof[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useTitle(t('Shared with you'));
  useEffect(() => {
    api
      .get<{ items: Proof[] }>('/guest/proofs')
      .then((r) => setItems(r.items))
      .catch((err) => setError(errorMessage(err)));
  }, []);
  if (items && items.length === 1) return <Navigate to={`/proofs/${items[0]!.id}`} replace />;
  return (
    <main className="page guest-home">
      <h1>{t('Shared with you')}</h1>
      {guest?.identified && (
        <p className="muted">
          {t('Reviewing as {name}', { name: guest.name || guest.email || '' })}
        </p>
      )}
      {error && <Alert kind="error">{error}</Alert>}
      {!items && !error && <Spinner label={t('Loading…')} />}
      {items && items.length === 0 && (
        <EmptyState title={t('Nothing to review right now')}>
          {t('You’re all caught up. We’ll email you when something needs your decision.')}
        </EmptyState>
      )}
      {items && items.length > 1 && (
        <ul className="proof-grid">
          {items.map((p) => (
            <li key={p.id}>
              <Link to={`/proofs/${p.id}`} className="proof-card">
                {p.currentVersion?.pages[0]?.thumb ? (
                  <img src={p.currentVersion.pages[0].thumb} alt="" loading="lazy" />
                ) : (
                  <FileImage size={32} strokeWidth={1.75} aria-hidden="true" />
                )}
                <strong className="truncate">{p.name}</strong>
                <StatusChip status={p.status} size="sm" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <PrivacyNote />
    </main>
  );
}

/** After "Not you?" or when access ended. */
export function GuestSignedOut({ ended = false }: { ended?: boolean }) {
  const [params] = useSearchParams();
  const proofId = params.get('proof');
  return (
    <AuthLayout title={ended ? t('Your access to this review ended') : t('You’ve signed out')}>
      <p>
        {ended
          ? t('The link was turned off or expired, or you were removed from the review.')
          : t('If this review was meant for someone else, they can open it from their own email.')}
      </p>
      {proofId && <RequestAccess proofId={proofId} />}
    </AuthLayout>
  );
}
