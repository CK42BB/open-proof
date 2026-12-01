// SPDX-License-Identifier: AGPL-3.0-only
// First-run wizard (PRD W-1, B-1): you and your organization → what you review most → finish.
import { useState, type FormEvent } from 'react';
import { FileText, Film, Image, Layers } from 'lucide-react';
import { product } from '@opensuite/brand';
import type { Me, ReviewFocus } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { Alert, Field, Switch, useTitle } from '../components/ui';
import { AuthLayout } from './AuthLayout';

const FOCUS: { value: ReviewFocus; label: string; hint: string; Icon: typeof Image }[] = [
  { value: 'images', label: 'Images', hint: 'Banners, social posts, photography', Icon: Image },
  {
    value: 'documents',
    label: 'Documents',
    hint: 'PDFs, packaging, print layouts',
    Icon: FileText,
  },
  { value: 'video', label: 'Video and audio', hint: 'Cuts, animations, radio spots', Icon: Film },
  { value: 'mixed', label: 'A mix', hint: 'A bit of everything', Icon: Layers },
];

export function Setup() {
  useTitle(t('Set up {product}', { product: product.name }));
  const signedIn = useStore((s) => s.signedIn);
  const [step, setStep] = useState<1 | 2>(1);
  const [form, setForm] = useState({ orgName: '', displayName: '', email: '', password: '' });
  const [focus, setFocus] = useState<ReviewFocus>('mixed');
  const [sample, setSample] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const next = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.password.length < 10) return setError(t('Passwords need at least 10 characters.'));
    setStep(2);
  };

  const finish = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ me: Me }>('/setup', {
        ...form,
        reviewFocus: focus,
        sampleProject: sample,
      });
      await signedIn(r.me);
    } catch (err) {
      setError(errorMessage(err));
      setStep(1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title={
        step === 1
          ? t('Set up {product}', { product: product.name })
          : t('What will you review most?')
      }
      subtitle={
        step === 1
          ? t('Create your organization and the owner account. This takes about a minute.')
          : t('We’ll pick sensible defaults for your team. You can change them later in settings.')
      }
    >
      <p className="step-count">{t('Step {n} of {total}', { n: step, total: 2 })}</p>
      {error && <Alert kind="error">{error}</Alert>}
      {step === 1 ? (
        <form onSubmit={next} className="stack">
          <Field
            label={t('Organization name')}
            required
            maxLength={80}
            value={form.orgName}
            onChange={set('orgName')}
            autoFocus
          />
          <Field
            label={t('Your name')}
            required
            maxLength={80}
            autoComplete="name"
            value={form.displayName}
            onChange={set('displayName')}
          />
          <Field
            label={t('Your email')}
            type="email"
            required
            autoComplete="email"
            value={form.email}
            onChange={set('email')}
          />
          <Field
            label={t('Password')}
            type="password"
            required
            minLength={10}
            autoComplete="new-password"
            hint={t('At least 10 characters.')}
            value={form.password}
            onChange={set('password')}
          />
          <button className="btn btn-primary btn-block">{t('Continue')}</button>
        </form>
      ) : (
        <form onSubmit={finish} className="stack">
          <fieldset className="choice-grid">
            <legend className="sr-only">{t('What will you review most?')}</legend>
            {FOCUS.map(({ value, label, hint, Icon }) => (
              <label key={value} className={focus === value ? 'choice selected' : 'choice'}>
                <input
                  type="radio"
                  name="focus"
                  value={value}
                  checked={focus === value}
                  onChange={() => setFocus(value)}
                />
                <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                <span className="choice-label">{t(label)}</span>
                <span className="choice-hint">{t(hint)}</span>
              </label>
            ))}
          </fieldset>
          <Switch
            label={t('Add an example project')}
            hint={t('Adds a small example project you can delete anytime.')}
            checked={sample}
            onChange={setSample}
          />
          <div className="row">
            <button type="button" className="btn" onClick={() => setStep(1)}>
              {t('Back')}
            </button>
            <button className="btn btn-primary grow" disabled={busy}>
              {busy ? t('Setting up…') : t('Finish setup')}
            </button>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
