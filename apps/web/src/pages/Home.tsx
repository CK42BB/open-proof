// SPDX-License-Identifier: AGPL-3.0-only
// Shared page states. The home page is projects/ProjectsHome.tsx.
import { Link } from 'react-router-dom';
import { t } from '../lib/i18n';
import { EmptyState, useTitle } from '../components/ui';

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
