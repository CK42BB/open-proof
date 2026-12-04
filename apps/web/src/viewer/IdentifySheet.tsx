// SPDX-License-Identifier: AGPL-3.0-only
// "Who are you?" for share-link visitors, and "Confirm it's still you" before a guest decides
// (ADR 0010). Name and email first (unless known), then the 6-digit code we email.
import { useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { useGuest } from '../lib/guest';
import { t } from '../lib/i18n';
import { Alert, Field, Modal } from '../components/ui';

export function IdentifySheet({
  reason,
  onDone,
  onClose,
}: {
  /** What the person is trying to do, shown as the sheet's purpose. */
  reason: 'comment' | 'decide';
  onDone: () => void;
  onClose: () => void;
}) {
  const me = useGuest((s) => s.me);
  const known = !!me?.identified;
  const [step, setStep] = useState<'who' | 'code'>(known ? 'code' : 'who');
  const [name, setName] = useState(me?.name ?? '');
  const [email, setEmail] = useState(me?.email ?? '');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const send = () =>
    run(async () => {
      if (known) await useGuest.getState().sendCode();
      else await useGuest.getState().identify(name, email);
      setSent(true);
      setStep('code');
    });

  const verify = () =>
    run(async () => {
      await useGuest.getState().verify(code);
      // Grants changed: the review state (and what this person may do) is reloaded.
      await api.get('/guest/me').catch(() => null);
      onDone();
    });

  const title =
    step === 'who'
      ? t('Tell us who you are')
      : known
        ? t('Confirm it’s you')
        : t('Check your email');

  return (
    <Modal title={title} onClose={onClose}>
      {step === 'who' ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <p>
            {reason === 'decide'
              ? t(
                  'Your decision is recorded with your name and email, so the team knows who approved.',
                )
              : t('Your comments show your name. We’ll email you a code to confirm your address.')}
          </p>
          <Field
            label={t('Your name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            required
            maxLength={80}
          />
          <Field
            label={t('Your email')}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
          />
          {error && <Alert kind="error">{error}</Alert>}
          <button type="submit" className="btn btn-primary" disabled={busy || !name || !email}>
            {t('Email me a code')}
          </button>
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          {sent ? (
            <p>
              {t('We sent a 6-digit code to {email}. It works for 15 minutes.', {
                email: me?.email ?? email,
              })}
            </p>
          ) : (
            <p>
              {t(
                'To keep decisions trustworthy, we check it’s still you. We’ll email a 6-digit code to {email}.',
                { email: me?.email ?? email },
              )}
            </p>
          )}
          {!sent ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void send()}
            >
              {t('Email me a code')}
            </button>
          ) : (
            <>
              <Field
                label={t('Code')}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                autoFocus
                required
              />
              {error && <Alert kind="error">{error}</Alert>}
              <div className="row">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || code.length !== 6}
                >
                  {t('Confirm')}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => void send()}>
                  {t('Send a new code')}
                </button>
              </div>
            </>
          )}
          {!sent && error && <Alert kind="error">{error}</Alert>}
        </form>
      )}
    </Modal>
  );
}
