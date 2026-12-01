// SPDX-License-Identifier: AGPL-3.0-only
// Home. Projects and proofs arrive in M1; until then this page offers the setup steps that work.
import { Link } from 'react-router-dom';
import { CheckCircle2, Circle, FolderOpen } from 'lucide-react';
import { isAdmin } from '@opensuite/proof-shared';
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { EmptyState, useTitle } from '../components/ui';

export function Home() {
  useTitle(t('Home'));
  const me = useStore((s) => s.me)!;
  const info = useStore((s) => s.info)!;
  const steps = [
    { done: me.totpEnabled, label: t('Turn on two-factor sign-in'), to: '/settings#security' },
    ...(isAdmin(me)
      ? [
          { done: false, label: t('Invite your team'), to: '/admin/invites' },
          {
            done: info.oidc.enabled,
            label: t('Connect single sign-on'),
            to: '/admin/organization',
          },
        ]
      : []),
  ];
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('Welcome, {name}', { name: me.displayName.split(' ')[0] ?? me.displayName })}</h1>
      </header>
      <section className="card" aria-labelledby="getting-started">
        <h2 id="getting-started">{t('Get your workspace ready')}</h2>
        <ul className="checklist">
          {steps.map((s) => (
            <li key={s.to} className={s.done ? 'done' : undefined}>
              {s.done ? (
                <CheckCircle2 size={18} strokeWidth={1.75} aria-label={t('Done')} />
              ) : (
                <Circle size={18} strokeWidth={1.75} aria-label={t('Not done')} />
              )}
              <Link to={s.to}>{s.label}</Link>
            </li>
          ))}
        </ul>
      </section>
      <EmptyState
        icon={<FolderOpen size={32} strokeWidth={1.5} />}
        title={t('Projects are coming next')}
      >
        {t(
          'This preview covers accounts and sign-in. Uploading work and collecting feedback arrive in the next release.',
        )}
      </EmptyState>
    </div>
  );
}

export function NotFound() {
  useTitle(t('Not found'));
  return (
    <div className="page">
      <EmptyState
        title={t('We couldn’t find that page')}
        action={
          <Link to="/" className="btn btn-primary">
            {t('Go home')}
          </Link>
        }
      >
        {t('It may have moved, or you may not have access to it.')}
      </EmptyState>
    </div>
  );
}
