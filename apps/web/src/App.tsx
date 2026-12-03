// SPDX-License-Identifier: AGPL-3.0-only
// Routing: boot → setup wizard / sign-in / 2FA gate / the app shell.
import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { setTwoFactorRequiredHandler, setUnauthorizedHandler } from './lib/api';
import { t } from './lib/i18n';
import { connectRealtime, disconnectRealtime } from './lib/realtime';
import { useStore } from './lib/store';
import { applyPreferences } from './lib/theme';
import { Shell } from './components/Shell';
import { Alert, Spinner, Toasts } from './components/ui';
import { AdminPage } from './admin/AdminPage';
import { NotFound } from './pages/Home';
import { ProjectsHome } from './projects/ProjectsHome';
import { ProjectPage } from './projects/ProjectPage';
import { useDirectory } from './lib/directory';
import { UploadTray } from './components/UploadTray';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { Setup } from './pages/Setup';
import { AuthLayout } from './pages/AuthLayout';
import { SettingsPage } from './settings/SettingsPage';
import { TwoFactorGate } from './settings/TwoFactorGate';

// The viewer (canvas, pdf.js glue) loads only when a proof is opened.
const ProofView = lazy(() => import('./viewer/ProofView').then((m) => ({ default: m.ProofView })));

/** Only same-site paths are valid post-sign-in destinations (no open redirects). */
export function safeReturnTo(v: string | null) {
  return v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : '/';
}

function Routed() {
  const { info, me, settings, loading, bootError, boot } = useStore();
  const location = useLocation();

  useEffect(() => {
    applyPreferences(me?.preferences);
    if (me) {
      connectRealtime();
      void useDirectory
        .getState()
        .load()
        .catch(() => {});
    } else disconnectRealtime();
  }, [me]);

  if (loading && !info)
    return (
      <main className="boot">
        <Spinner label={t('Starting…')} />
      </main>
    );
  if (bootError || !info)
    return (
      <AuthLayout title={t('Can’t reach the server')}>
        <Alert kind="error">{bootError}</Alert>
        <button type="button" className="btn btn-primary btn-block" onClick={() => void boot()}>
          {t('Try again')}
        </button>
      </AuthLayout>
    );

  if (info.setupRequired)
    return (
      <Routes>
        <Route path="/setup" element={<Setup />} />
        <Route path="*" element={<Navigate to="/setup" replace />} />
      </Routes>
    );

  if (!me) {
    const returnTo = location.pathname + location.search;
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/invite/:code" element={<Register />} />
        <Route
          path="*"
          element={
            <Navigate
              to={
                returnTo === '/' || returnTo.startsWith('/setup')
                  ? '/login'
                  : `/login?returnTo=${encodeURIComponent(returnTo)}`
              }
              replace
            />
          }
        />
      </Routes>
    );
  }

  if (settings?.require2fa && !me.totpEnabled && !me.isBot) return <TwoFactorGate />;

  return (
    <Routes>
      <Route
        path="/login"
        element={
          <Navigate
            to={safeReturnTo(new URLSearchParams(location.search).get('returnTo'))}
            replace
          />
        }
      />
      <Route path="/setup" element={<Navigate to="/" replace />} />
      <Route path="/invite/:code" element={<Navigate to="/" replace />} />
      <Route
        path="/proofs/:id"
        element={
          <Suspense
            fallback={
              <main className="boot">
                <Spinner label={t('Opening proof…')} />
              </main>
            }
          >
            <ProofView />
          </Suspense>
        }
      />
      <Route
        path="*"
        element={
          <Shell>
            <Routes>
              <Route path="/" element={<ProjectsHome />} />
              <Route path="/projects/:id" element={<ProjectPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/admin/*" element={<AdminPage />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
            <UploadTray />
          </Shell>
        }
      />
    </Routes>
  );
}

export function App() {
  const boot = useStore((s) => s.boot);
  useEffect(() => {
    setUnauthorizedHandler(() => useStore.setState({ me: null, settings: null }));
    setTwoFactorRequiredHandler(() => void useStore.getState().refreshMe());
    void boot();
  }, [boot]);
  return (
    <BrowserRouter>
      <Routed />
      <Toasts />
    </BrowserRouter>
  );
}
