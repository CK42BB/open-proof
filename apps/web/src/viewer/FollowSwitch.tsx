// SPDX-License-Identifier: AGPL-3.0-only
// Follow a proof (PRD N-4): get notified of new versions and decisions. Its owner and anyone
// who commented follow it already, until they turn this off.
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { t } from '../lib/i18n';
import { toastError, useStore } from '../lib/store';
import { Switch } from '../components/ui';

export function FollowSwitch({ proofId }: { proofId: string }) {
  const me = useStore((s) => s.me);
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!me) return;
    api.get<{ following: boolean }>(`/proofs/${proofId}/follow`).then(
      (r) => setOn(r.following),
      () => setOn(null),
    );
  }, [proofId, me]);
  if (!me || on === null) return null;
  return (
    <Switch
      label={t('Follow this proof')}
      hint={t('Get notified about new versions and decisions.')}
      checked={on}
      onChange={async (next) => {
        setOn(next);
        try {
          await api.put(`/proofs/${proofId}/follow`, { following: next });
        } catch (err) {
          setOn(!next);
          toastError(err);
        }
      }}
    />
  );
}
