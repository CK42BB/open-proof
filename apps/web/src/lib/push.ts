// SPDX-License-Identifier: AGPL-3.0-only
// Web Push for internal users (PRD N-3). The service worker is registered only when someone
// turns notifications on for this device, never on page load.
// Ported from Chat apps/web/src/lib/notify.ts @ 7a59d48 (push parts only).
import { api } from './api';
import { useStore } from './store';

/** `server_off`: the operator hasn't turned Web Push on (OPROOF_WEB_PUSH). */
export type PushState = 'server_off' | 'unsupported' | 'denied' | 'off' | 'on';

export function pushSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/** VAPID public keys are base64url; PushManager wants the raw bytes. */
export function urlBase64ToUint8Array(base64: string) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  const existing = await navigator.serviceWorker.getRegistration('/');
  return existing ?? navigator.serviceWorker.register('/sw.js');
}

/** Is this browser subscribed right now? */
export async function pushState(): Promise<PushState> {
  if (!useStore.getState().info?.vapidPublicKey) return 'server_off';
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  return sub ? 'on' : 'off';
}

/** Ask for permission, subscribe this browser, and tell the server. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const key = useStore.getState().info?.vapidPublicKey;
  if (!key) return 'unsupported';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  await registration();
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    }));
  const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await api.post('/push/subscribe', { endpoint: json.endpoint, keys: json.keys });
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api.post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
  return 'off';
}

/** Clicking an OS notification asks the open window to navigate (see public/sw.js). */
export function onPushNavigate(go: (url: string) => void) {
  if (!('serviceWorker' in navigator)) return () => {};
  const handler = (e: MessageEvent) => {
    const url = e.data?.type === 'navigate' ? e.data.url : null;
    if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')) go(url);
  };
  navigator.serviceWorker.addEventListener('message', handler);
  return () => navigator.serviceWorker.removeEventListener('message', handler);
}
