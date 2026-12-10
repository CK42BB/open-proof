// SPDX-License-Identifier: AGPL-3.0-only
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@opensuite/brand/tokens.css';
import './styles/app.css';
import { App } from './App';
import { useNotifications } from './lib/notifications';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Installable app (PRD L-1): the service worker serves the app shell when offline and receives
// Web Push. Production builds only, so development never runs a stale cached shell.
if ('serviceWorker' in navigator && import.meta.env.PROD)
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* the app works without it: no offline shell, no push */
    });
  });

// The unread count on the installed app's icon, where the system supports badges.
useNotifications.subscribe((s, prev) => {
  if (s.unread === prev.unread || !('setAppBadge' in navigator)) return;
  (s.unread ? navigator.setAppBadge(s.unread) : navigator.clearAppBadge()).catch(() => {});
});
