// SPDX-License-Identifier: AGPL-3.0-only
// The suite shell: left nav (suite mark + product glyph), main content. Same layout in every
// suite product (brand/CLAUDE.brand.md §4). On narrow screens the nav becomes a top bar.
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { ClipboardCheck, FolderOpen, LogOut, Menu, Search, Settings, Shield } from 'lucide-react';
import { product } from '@opensuite/brand';
import { isAdmin } from '@opensuite/proof-shared';
import { plural, t } from '../lib/i18n';
import { useNotifications } from '../lib/notifications';
import { onPushNavigate } from '../lib/push';
import { useStore } from '../lib/store';
import { switcherKeys, useQuickSwitcher } from '../lib/search';
import { ShellShortcuts } from './GlobalShortcuts';
import { NotificationsBell } from './NotificationsBell';
import { Avatar, Glyph } from './ui';

export function Shell({ children }: { children: ReactNode }) {
  const me = useStore((s) => s.me)!;
  const org = useStore((s) => s.info?.orgName);
  const signOut = useStore((s) => s.signOut);
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const waiting = useNotifications((s) => s.reviewsWaiting);

  useEffect(() => {
    void useNotifications
      .getState()
      .loadReviewCount()
      .catch(() => {});
    const stop = onPushNavigate((url) => navigate(url));
    return () => {
      stop();
      useNotifications.getState().reset();
    };
  }, [navigate]);

  const link = ({ isActive }: { isActive: boolean }) => (isActive ? 'nav-link active' : 'nav-link');

  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        {t('Skip to content')}
      </a>
      <nav className={open ? 'nav open' : 'nav'} aria-label={t('Main')}>
        <div className="nav-head">
          <Glyph name="suite" size={22} />
          <Glyph name="proof" size={22} />
          <div className="nav-title">
            <strong>{product.name}</strong>
            {org && <span>{org}</span>}
          </div>
          <NotificationsBell />
          <button
            type="button"
            className="icon-btn nav-search"
            aria-label={t('Quick switcher ({keys})', { keys: switcherKeys() })}
            title={t('Find a project, proof or comment ({keys})', { keys: switcherKeys() })}
            aria-keyshortcuts="Control+K Meta+K"
            onClick={() => useQuickSwitcher.getState().show()}
          >
            <Search size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn nav-toggle"
            aria-expanded={open}
            aria-controls="nav-links"
            aria-label={t('Menu')}
            onClick={() => setOpen(!open)}
          >
            <Menu size={20} strokeWidth={1.75} />
          </button>
        </div>
        <div id="nav-links" className="nav-links" onClick={() => setOpen(false)}>
          <NavLink
            to="/"
            className={({ isActive }) =>
              isActive || location.pathname.startsWith('/projects/')
                ? 'nav-link active'
                : 'nav-link'
            }
            end
          >
            <FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Projects')}
          </NavLink>
          <NavLink to="/reviews" className={link}>
            <ClipboardCheck size={16} strokeWidth={1.75} aria-hidden="true" /> {t('My reviews')}
            {!!waiting && (
              <span className="nav-count tabular">
                {waiting}
                <span className="sr-only">
                  {' '}
                  {plural(
                    waiting,
                    'proof waiting for your decision',
                    'proofs waiting for your decision',
                  )}
                </span>
              </span>
            )}
          </NavLink>
          <NavLink to="/search" className={link}>
            <Search size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Search')}
          </NavLink>
          <NavLink to="/settings" className={link}>
            <Settings size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Your account')}
          </NavLink>
          {isAdmin(me) && (
            <NavLink to="/admin" className={link}>
              <Shield size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Administration')}
            </NavLink>
          )}
        </div>
        <div className="nav-foot">
          <Avatar id={me.id} name={me.displayName} size={28} />
          <div className="nav-user">
            <span>{me.displayName}</span>
            <span className="nav-email">{me.email}</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void signOut()}
            aria-label={t('Sign out')}
            title={t('Sign out')}
          >
            <LogOut size={16} strokeWidth={1.75} />
          </button>
        </div>
      </nav>
      <main id="main" className="main" tabIndex={-1}>
        {children}
      </main>
      <ShellShortcuts />
    </div>
  );
}
