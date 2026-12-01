// SPDX-License-Identifier: AGPL-3.0-only
// Two-factor (TOTP) enrollment: secret + QR code, confirmation, recovery codes.
// Adapted from Chat apps/web/src/settings/TwoFactorSetup.tsx @ 6faa2f5.
import { useMemo, useState, type FormEvent } from 'react';
import { Copy, Download, ShieldCheck } from 'lucide-react';
import { product } from '@opensuite/brand';
import { api } from '../lib/api';
import { t } from '../lib/i18n';
import { toast, toastError, useStore } from '../lib/store';
import { copyText, Field } from '../components/ui';
import { encodeQr, qrSvgPath } from './qr';

export function QrCode({ text, size = 192 }: { text: string; size?: number }) {
  const { path, dim } = useMemo(() => {
    const qr = encodeQr(text);
    return { path: qrSvgPath(qr), dim: qr.size + 8 };
  }, [text]);
  return (
    <svg
      className="qr"
      width={size}
      height={size}
      viewBox={`0 0 ${dim} ${dim}`}
      role="img"
      aria-label={t('QR code for your authenticator app')}
      shapeRendering="crispEdges"
    >
      <path d={path} />
    </svg>
  );
}

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  const href = useMemo(
    () =>
      URL.createObjectURL(
        new Blob([`${t('{product} recovery codes', { product: product.name })}\n\n${text}\n`], {
          type: 'text/plain',
        }),
      ),
    [text],
  );
  return (
    <div className="stack">
      <Alertish />
      <p className="muted">
        {t(
          'Save these recovery codes somewhere safe. Each one signs you in once if you lose your device.',
        )}
      </p>
      <pre className="secret-box codes">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </pre>
      <div className="row wrap">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            copyText(text).then((ok) =>
              toast(ok ? t('Copied') : t('Copy failed. Select the codes and copy them manually.')),
            )
          }
        >
          <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Copy')}
        </button>
        <a className="btn btn-sm" href={href} download="recovery-codes.txt">
          <Download size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Download')}
        </a>
        <span className="grow" />
        <button type="button" className="btn btn-primary btn-sm" onClick={onDone}>
          {t('I saved these')}
        </button>
      </div>
    </div>
  );
}

function Alertish() {
  return (
    <p className="ok-line">
      <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />{' '}
      <strong>{t('Two-factor sign-in is on.')}</strong>
    </p>
  );
}

export function TwoFactorSetup({ onEnabled }: { onEnabled: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);

  const begin = async () => {
    setBusy(true);
    try {
      setSetup(await api.post<{ secret: string; uri: string }>('/auth/totp/setup'));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!setup) return;
    setBusy(true);
    try {
      const r = await api.post<{ recoveryCodes: string[] }>('/auth/totp/enable', {
        secret: setup.secret,
        code: code.trim(),
      });
      setCodes(r.recoveryCodes);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const finish = async () => {
    await useStore.getState().refreshMe();
    onEnabled();
  };

  if (codes) return <RecoveryCodes codes={codes} onDone={finish} />;
  if (!setup)
    return (
      <div className="stack">
        <p className="muted">
          {t(
            'Protect your account with a one-time code from an authenticator app on your phone or in your password manager.',
          )}
        </p>
        <div>
          <button type="button" className="btn btn-primary" onClick={begin} disabled={busy}>
            {t('Set up two-factor sign-in')}
          </button>
        </div>
      </div>
    );
  const grouped = setup.secret.match(/.{1,4}/g)?.join(' ') ?? setup.secret;
  return (
    <form onSubmit={confirm} className="stack">
      <p>{t('Scan this QR code with your authenticator app.')}</p>
      <QrCode text={setup.uri} />
      <p className="muted small">{t('Can’t scan it? Enter this key in the app instead:')}</p>
      <div className="secret-box">
        <span className="grow">{grouped}</span>
        <button
          type="button"
          className="icon-btn"
          aria-label={t('Copy key')}
          onClick={() => copyText(setup.secret).then((ok) => ok && toast(t('Copied')))}
        >
          <Copy size={14} strokeWidth={1.75} />
        </button>
      </div>
      <Field
        label={t('6-digit code from the app')}
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <div>
        <button className="btn btn-primary" disabled={busy || code.trim().length < 6}>
          {t('Turn on')}
        </button>
      </div>
    </form>
  );
}
