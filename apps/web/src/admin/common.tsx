// SPDX-License-Identifier: AGPL-3.0-only
// Shared pieces of the administration pages.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { t } from '../lib/i18n';
import { Alert } from '../components/ui';

/** Load-once helper with loading and error states. */
export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    setError(null);
    api.get<T>(path).then(setData, (e: Error) => setError(e.message));
  }, [path]);
  useEffect(reload, [reload]);
  return { data, setData, error, reload };
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <Alert kind="error">
      {message}{' '}
      <button type="button" className="link-btn" onClick={retry}>
        {t('Try again')}
      </button>
    </Alert>
  );
}
