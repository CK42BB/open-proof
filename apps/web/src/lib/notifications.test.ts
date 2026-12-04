// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Notification } from '@opensuite/proof-shared';
import { handleNotificationEvent, useNotifications } from './notifications';
import { urlBase64ToUint8Array } from './push';

const n = (id: string, read = false): Notification => ({
  id,
  kind: 'mention',
  proofId: 'p',
  threadId: null,
  actor: null,
  title: `Note ${id}`,
  text: '',
  url: '/proofs/p',
  read,
  createdAt: '2026-12-03T10:00:00.000Z',
});

afterEach(() => {
  useNotifications.getState().reset();
  vi.restoreAllMocks();
});

describe('notifications store', () => {
  it('adds realtime notifications once and counts them unread', () => {
    handleNotificationEvent(n('a'));
    handleNotificationEvent(n('a'));
    handleNotificationEvent(n('b', true));
    const s = useNotifications.getState();
    expect(s.items.map((x) => x.id)).toEqual(['b', 'a']);
    expect(s.unread).toBe(1);
  });

  it('marks read optimistically', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    useNotifications.setState({ items: [n('a'), n('b'), n('c', true)], unread: 2 });
    await useNotifications.getState().markRead(['a']);
    expect(useNotifications.getState().unread).toBe(1);
    await useNotifications.getState().markRead();
    expect(useNotifications.getState().unread).toBe(0);
    expect(useNotifications.getState().items.every((x) => x.read)).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('push', () => {
  it('decodes base64url VAPID keys', () => {
    expect([...urlBase64ToUint8Array('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
  });
});
