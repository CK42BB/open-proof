// SPDX-License-Identifier: AGPL-3.0-only
// Shown when the organization requires 2FA and the user hasn't set it up. The server enforces
// the same rule (routes answer 403 totp_setup_required), so this screen is guidance, not the guard.
import { t } from '../lib/i18n';
import { useStore } from '../lib/store';
import { AuthLayout } from '../pages/AuthLayout';
import { TwoFactorSetup } from './TwoFactorSetup';

export function TwoFactorGate() {
  const org = useStore((s) => s.info?.orgName ?? '');
  const signOut = useStore((s) => s.signOut);
  return (
    <AuthLayout
      title={t('Set up two-factor sign-in')}
      subtitle={t('{org} requires two-factor sign-in for every account. It takes about a minute.', {
        org,
      })}
    >
      <TwoFactorSetup onEnabled={() => {}} />
      <p className="auth-foot">
        <button type="button" className="link-btn" onClick={() => void signOut()}>
          {t('Sign out')}
        </button>
      </p>
    </AuthLayout>
  );
}
