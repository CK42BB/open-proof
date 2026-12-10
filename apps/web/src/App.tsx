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
import { useGuest } from './lib/guest';
import { GuestHome, GuestSignedOut, RedeemPage, SharePage } from './pages/Guest';
import { MyReviews } from './pages/MyReviews';
import { CHAT_LINK_KEY, ChatLinkPage } from './pages/ChatLinkPage';
import { ShortcutsPage } from './pages/ShortcutsPage';
import { SearchPage } from './pages/SearchPage';
import { VerifyPage } from './pages/VerifyPage';
import { QuickSwitcher } from './components/QuickSwitcher';

// The viewer (canvas, pdf.js glue) loads only when a proof is opened.
const ProofView = lazy(() => import('./viewer/ProofView').then((m) => ({ default: m.ProofView })));
const CompareView = lazy(() =>
  import('./viewer/CompareView').then((m) => ({ default: m.CompareView })),
);

const viewerFallback = (
  <main className="boot">
    <Spinner label={t('Opening proof…')} />
  </main>
);

/** The viewer routes, shared by internal people and guests (both outside the shell). */
const viewerRoutes = [
  <Route
    key="proof"
    path="/proofs/:id"
    element={
      <Suspense fallback={viewerFallback}>
        <ProofView />
      </Suspense>
    }
  />,
  <Route
    key="compare"
    path="/proofs/:id/compare"
    element={
      <Suspense fallback={viewerFallback}>
        <CompareView />
      </Suspense>
    }
  />,
];

/** Only same-site paths are valid post-sign-in destinations (no open redirects). */
export function safeReturnTo(v: string | null) {
  return v && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') ? v : '/';
}

function Routed() {
  const { info, me, settings, loading, bootError, boot } = useStore();
  const guest = useGuest((s) => s.me);
  const guestChecked = useGuest((s) => s.checked);
  const guestEnded = useGuest((s) => s.ended);
  const location = useLocation();

  useEffect(() => {
    applyPreferences(me?.preferences);
    if (me) {
      connectRealtime();
      void useDirectory
        .getState()
        .load()
        .catch(() => {});
    } else if (guest) connectRealtime();
    else disconnectRealtime();
  }, [me, guest?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // No user session: is there a guest session (an external reviewer)?
  useEffect(() => {
    if (!loading && info && !info.setupRequired && !me && !guestChecked)
      void useGuest.getState().load();
  }, [loading, info, me, guestChecked]);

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
    // The chat connect code is in the fragment, which the sign-in redirect drops: keep it for
    // this tab only (not in the URL, so it reaches no server log).
    if (location.pathname === '/chat/link' && location.hash)
      sessionStorage.setItem(CHAT_LINK_KEY, location.hash.slice(1));
    const guestEntry = [
      <Route key="r" path="/r/:proofId" element={<RedeemPage />} />,
      <Route key="s" path="/s/:token" element={<SharePage />} />,
      <Route key="out" path="/signed-out" element={<GuestSignedOut />} />,
    ];
    if (!guestChecked && !/^\/(r|s|login|invite|signed-out)\//.test(location.pathname + '/'))
      return (
        <main className="boot">
          <Spinner label={t('Starting…')} />
        </main>
      );
    if (guest)
      return (
        <Routes>
          {guestEntry}
          {viewerRoutes}
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<GuestHome />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      );
    if (guestEnded) return <GuestSignedOut ended />;
    return (
      <Routes>
        {guestEntry}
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
    <>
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
        <Route path="/r/:proofId" element={<RedeemPage />} />
        <Route path="/s/:token" element={<SharePage />} />
        {viewerRoutes}
        <Route
          path="*"
          element={
            <Shell>
              <Routes>
                <Route path="/" element={<ProjectsHome />} />
                <Route path="/projects/:id" element={<ProjectPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/settings/notifications" element={<SettingsPage />} />
                <Route path="/reviews" element={<MyReviews />} />
                <Route path="/admin/*" element={<AdminPage />} />
                <Route path="/search" element={<SearchPage />} />
                <Route path="/shortcuts" element={<ShortcutsPage />} />
                <Route path="/verify/:id" element={<VerifyPage />} />
                <Route path="/chat/link" element={<ChatLinkPage />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
              <UploadTray />
            </Shell>
          }
        />
      </Routes>
      {/* Ctrl/⌘-K, everywhere a signed-in person goes (the viewer too). */}
      <QuickSwitcher />
    </>
  );
}

export function App() {
  const boot = useStore((s) => s.boot);
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (useStore.getState().me) useStore.setState({ me: null, settings: null });
      else useGuest.getState().end();
    });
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
