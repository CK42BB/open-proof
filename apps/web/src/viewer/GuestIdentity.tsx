// SPDX-License-Identifier: AGPL-3.0-only
// "Reviewing as Ana · Not you?" (skill proof-external-review-security §2): a forwarded link
// must never silently act as someone else. Shown in the viewer bar and in the Review panel.
import { useGuest } from '../lib/guest';
import { t } from '../lib/i18n';

export function GuestIdentity({
  proofId,
  className = '',
}: {
  proofId: string;
  className?: string;
}) {
  const guest = useGuest((s) => s.me);
  if (!guest) return null;
  return (
    <span className={`reviewing-as small ${className}`}>
      {guest.identified
        ? t('Reviewing as {name}', { name: guest.name || guest.email || '' })
        : t('Viewing a shared link')}{' '}
      <button
        type="button"
        className="link-btn"
        onClick={() =>
          void useGuest
            .getState()
            .signOut()
            .then(() => (window.location.href = `/signed-out?proof=${proofId}`))
        }
      >
        {guest.identified ? t('Not you?') : t('Leave')}
      </button>
    </span>
  );
}
