// SPDX-License-Identifier: AGPL-3.0-only
// Quick switcher (PRD Q-4): Ctrl/⌘-K anywhere for signed-in people. A modal dialog holding an
// APG combobox: the input owns focus, arrow keys move through the listbox (aria-activedescendant),
// Enter opens, Escape closes and focus returns to where it was. Projects match by name locally;
// proofs, comments and PDF text come from the search API as you type.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, FolderOpen, Search, X } from 'lucide-react';
import type { Project, SearchHit } from '@opensuite/proof-shared';
import { api } from '../lib/api';
import { plural, t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { hitHref, hitKey, matchProjects, useQuickSwitcher } from '../lib/search';
import { HitIcon, hitTitle, Snippet } from './SearchHit';
import './search.css';

/** Mount once inside the router for signed-in people: it owns the global shortcut. */
export function QuickSwitcher() {
  const open = useQuickSwitcher((s) => s.open);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'k' &&
        !e.isComposing
      ) {
        e.preventDefault();
        useQuickSwitcher.getState().show();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => () => useQuickSwitcher.getState().hide(), []);
  return open ? <SwitcherDialog /> : null;
}

type Option =
  | { type: 'project'; project: Project; href: string }
  | { type: 'hit'; hit: SearchHit; href: string; key: string }
  | { type: 'all'; href: string };

const SEARCH_LIMIT = 8;

function SwitcherDialog() {
  const hide = useQuickSwitcher((s) => s.hide);
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const returnTo = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const navigated = useRef(false);
  const listId = useId();
  const optId = (i: number) => `${listId}-o${i}`;
  const projects = useProjects((s) => s.projects);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const q = query.trim();

  useEffect(() => {
    const d = dialog.current;
    const back = returnTo.current;
    if (d && !d.open) d.showModal?.();
    input.current?.focus();
    if (!useProjects.getState().projects)
      void useProjects
        .getState()
        .loadProjects()
        .catch(() => {});
    return () => {
      d?.close?.();
      // Focus goes back where it was, unless we went somewhere else.
      if (!navigated.current && back?.isConnected) back.focus();
    };
  }, []);

  // Search as you type (debounced; a newer query cancels the older request).
  useEffect(() => {
    setFailed(false);
    if (!q) {
      setHits(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      api
        .get<{
          items: SearchHit[];
        }>(`/search?q=${encodeURIComponent(q)}&limit=${SEARCH_LIMIT}`, { signal: ctl.signal })
        .then((r) => {
          setHits(r.items);
          setSearching(false);
        })
        .catch((err: Error) => {
          if (err.name === 'AbortError') return;
          setHits([]);
          setFailed(true);
          setSearching(false);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q]);

  const projectOptions = useMemo<Option[]>(() => {
    const list = projects ?? [];
    const shown = q
      ? matchProjects(list, q)
      : list.filter((p) => p.status === 'active').slice(0, 6);
    return shown.map((project) => ({
      type: 'project',
      project,
      href: `/projects/${project.id}`,
    }));
  }, [projects, q]);
  const hitOptions = useMemo<Option[]>(
    () =>
      (hits ?? []).map((hit, i) => ({ type: 'hit', hit, href: hitHref(hit), key: hitKey(hit, i) })),
    [hits],
  );
  const allOption: Option[] = q
    ? [{ type: 'all', href: `/search?q=${encodeURIComponent(q)}` }]
    : [];
  const options = [...projectOptions, ...hitOptions, ...allOption];

  useEffect(() => setActive(0), [q, hits, projects]);
  useEffect(() => {
    document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (o: Option | undefined) => {
    if (!o) return;
    navigated.current = true;
    hide();
    navigate(o.href);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (options.length ? (i + 1) % options.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (options.length ? (i - 1 + options.length) % options.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(options[active]);
    }
  };

  const status = !q
    ? ''
    : searching
      ? t('Searching…')
      : failed
        ? t('Search isn’t available right now. Projects still match by name.')
        : plural(
            projectOptions.length + hitOptions.length,
            '{n} result. Use the up and down arrows to choose, Enter to open.',
            '{n} results. Use the up and down arrows to choose, Enter to open.',
          );

  let index = 0;
  const option = (o: Option, body: React.ReactNode) => {
    const i = index++;
    return (
      <div
        key={o.type === 'project' ? `p:${o.project.id}` : o.type === 'hit' ? o.key : 'all'}
        id={optId(i)}
        role="option"
        aria-selected={i === active}
        className={i === active ? 'qs-option active' : 'qs-option'}
        onMouseMove={() => i !== active && setActive(i)}
        onMouseDown={(e) => e.preventDefault() /* keep focus in the input */}
        onClick={() => go(o)}
      >
        {body}
      </div>
    );
  };

  return (
    <dialog
      ref={dialog}
      className="modal qs"
      aria-label={t('Quick switcher')}
      onCancel={(e) => {
        e.preventDefault();
        hide();
      }}
      onClick={(e) => e.target === e.currentTarget && hide()}
    >
      <div className="qs-field">
        <Search size={18} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={t('Find a project, proof or comment')}
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options.length ? optId(active) : undefined}
          placeholder={t('Find a project, proof or comment')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          maxLength={200}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <kbd className="qs-esc" aria-hidden="true">
          {t('Esc')}
        </kbd>
        <button type="button" className="icon-btn qs-close" aria-label={t('Close')} onClick={hide}>
          <X size={18} strokeWidth={1.75} />
        </button>
      </div>
      <div id={listId} role="listbox" aria-label={t('Results')} className="qs-list">
        {projectOptions.length > 0 && (
          <div role="group" aria-labelledby={`${listId}-gp`}>
            <div id={`${listId}-gp`} role="presentation" className="qs-group">
              {q ? t('Projects') : t('Your projects')}
            </div>
            {projectOptions.map((o) =>
              option(
                o,
                <>
                  <FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="qs-text">
                    <span className="qs-title truncate">
                      {o.type === 'project' && o.project.name}
                    </span>
                    {o.type === 'project' && o.project.status === 'archived' && (
                      <span className="qs-sub">{t('Archived')}</span>
                    )}
                  </span>
                </>,
              ),
            )}
          </div>
        )}
        {hitOptions.length > 0 && (
          <div role="group" aria-labelledby={`${listId}-gh`}>
            <div id={`${listId}-gh`} role="presentation" className="qs-group">
              {t('Proofs, comments and PDF text')}
            </div>
            {hitOptions.map((o) =>
              o.type === 'hit'
                ? option(
                    o,
                    <>
                      <HitIcon hit={o.hit} />
                      <span className="qs-text">
                        <span className="qs-title truncate">{hitTitle(o.hit)}</span>
                        <span className="qs-sub truncate">
                          {o.hit.kind === 'proof' ? o.hit.projectName : <Snippet hit={o.hit} />}
                        </span>
                      </span>
                    </>,
                  )
                : null,
            )}
          </div>
        )}
        {allOption.map((o) =>
          option(
            o,
            <>
              <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="qs-text">
                <span className="qs-title truncate">{t('See all results for “{q}”', { q })}</span>
              </span>
            </>,
          ),
        )}
      </div>
      {q && !searching && !failed && projectOptions.length + hitOptions.length === 0 && (
        <p className="qs-note">
          {t('Nothing matches “{q}”. Try fewer words, or open the search page for more.', { q })}
        </p>
      )}
      {failed && (
        <p className="qs-note">
          {t('Search isn’t available right now. Projects still match by name.')}
        </p>
      )}
      {!q && !projectOptions.length && projects && (
        <p className="qs-note">{t('Type a project, proof or comment to find it.')}</p>
      )}
      <div className="qs-foot small muted" aria-hidden="true">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> {t('to choose')}
        </span>
        <span>
          <kbd>{t('Enter')}</kbd> {t('to open')}
        </span>
        <span>
          <kbd>{t('Esc')}</kbd> {t('to close')}
        </span>
      </div>
      <div className="sr-only" role="status" aria-live="polite">
        {status}
      </div>
    </dialog>
  );
}
