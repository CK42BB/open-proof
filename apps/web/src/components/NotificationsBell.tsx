// SPDX-License-Identifier: AGPL-3.0-only
// The notifications button in the nav header and its panel (PRD N-1). The unread count is
// text, never a colored dot alone. Esc or a click outside closes the panel and returns focus.
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlarmClock, AlertTriangle, Bell, CheckCheck } from 'lucide-react';
import type { Notification } from '@opensuite/proof-shared';
import { fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useNotifications } from '../lib/notifications';
import { Spinner } from './ui';
import './notifications.css';

export function NotificationsBell() {
  const { items, unread, loaded, load, markRead } = useNotifications();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const navigate = useNavigate();

  useEffect(() => {
    if (!loaded) void load().catch(() => setError(true));
  }, [loaded, load]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() =>
      (panel.current?.querySelector('a, button') as HTMLElement | null)?.focus(),
    );
    const onDown = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!panel.current?.contains(el) && !button.current?.contains(el)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const go = (n: Notification) => {
    if (!n.read) void markRead([n.id]);
    close(false);
    navigate(n.url);
  };

  const label =
    unread > 0
      ? plural(unread, 'Notifications, {n} unread', 'Notifications, {n} unread')
      : t('Notifications');

  return (
    <div className="notif">
      <button
        ref={button}
        type="button"
        className="icon-btn notif-btn"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Bell size={20} strokeWidth={1.75} aria-hidden="true" />
        {unread > 0 && (
          <span className="notif-count tabular" aria-hidden="true">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={panel}
          id={panelId}
          className="notif-panel"
          role="region"
          aria-label={t('Notifications')}
        >
          <div className="notif-head">
            <h2>{t('Notifications')}</h2>
            {unread > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => void markRead()}>
                <CheckCheck size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Mark all read')}
              </button>
            )}
          </div>
          {error ? (
            <p className="notif-empty">
              {t('Notifications couldn’t load.')}{' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setError(false);
                  void load().catch(() => setError(true));
                }}
              >
                {t('Try again')}
              </button>
            </p>
          ) : !loaded ? (
            <div className="notif-empty">
              <Spinner label={t('Loading notifications…')} />
            </div>
          ) : items.length === 0 ? (
            <p className="notif-empty">
              {t(
                'You’re all caught up. We’ll let you know when someone asks for your review, mentions you or decides on your work.',
              )}
            </p>
          ) : (
            <ul className="notif-list">
              {items.map((n) => (
                <li key={n.id}>
                  <a
                    href={n.url}
                    className={n.read ? 'notif-item' : 'notif-item unread'}
                    onClick={(e) => {
                      e.preventDefault();
                      go(n);
                    }}
                  >
                    <span className="notif-title">
                      {!n.read && <span className="sr-only">{t('Unread:')} </span>}
                      <KindMark kind={n.kind} />
                      {n.title}
                    </span>
                    {n.text && <span className="notif-text clamp-2">{n.text}</span>}
                    <span className="notif-meta" title={fullTime(n.createdAt)}>
                      {!n.read && (
                        <span className="notif-new" aria-hidden="true">
                          {t('New')}
                        </span>
                      )}
                      {relativeTime(n.createdAt)}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          <div className="notif-foot small">
            <a
              href="/settings#notifications"
              onClick={(e) => {
                e.preventDefault();
                close(false);
                navigate('/settings#notifications');
              }}
            >
              {t('Notification settings')}
            </a>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Due-date reminders carry an icon and a spoken label (never color alone): overdue is a
 * warning, due soon is a calmer clock.
 */
function KindMark({ kind }: { kind: Notification['kind'] }) {
  if (kind === 'overdue')
    return (
      <span className="notif-kind overdue">
        <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">{t('Overdue:')} </span>
      </span>
    );
  if (kind === 'due_soon')
    return (
      <span className="notif-kind due-soon">
        <AlarmClock size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">{t('Due soon:')} </span>
      </span>
    );
  return null;
}
