// SPDX-License-Identifier: AGPL-3.0-only
// Search (PRD Q-3): proof names and descriptions, comments and PDF text, best matches first.
// The query and project filter live in the URL (/search?q=…&project=…), so results can be
// shared and the back button works.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import type { SearchHit } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { plural, t } from '../lib/i18n';
import { useProjects } from '../lib/projects';
import { hitHref, hitKey, switcherKeys } from '../lib/search';
import { Alert, EmptyState, Spinner, useTitle } from '../components/ui';
import { HitIcon, hitKindLabel, hitTitle, Snippet } from '../components/SearchHit';
import '../components/search.css';

const LIMIT = 50;

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const projectId = params.get('project') ?? '';
  const projects = useProjects((s) => s.projects);
  const [text, setText] = useState(q);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useTitle(q ? t('Search: {q}', { q }) : t('Search'));

  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (!projects)
      void useProjects
        .getState()
        .loadProjects()
        .catch(() => {});
  }, [projects]);

  useEffect(() => {
    setError(null);
    setHits(null);
    if (!q) return;
    const ctl = new AbortController();
    // A loading indicator only when it takes more than 300 ms (brand principle 5).
    const timer = setTimeout(() => setSlow(true), 300);
    const qs = new URLSearchParams({ q, limit: String(LIMIT) });
    if (projectId) qs.set('projectId', projectId);
    api
      .get<{ items: SearchHit[] }>(`/search?${qs}`, { signal: ctl.signal })
      .then((r) => setHits(r.items))
      .catch((err: Error) => {
        if (err.name !== 'AbortError') setError(errorMessage(err));
      })
      .finally(() => {
        clearTimeout(timer);
        setSlow(false);
      });
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, projectId, attempt]);

  const update = (next: { q?: string; project?: string }) => {
    const p = new URLSearchParams();
    const nq = (next.q ?? q).trim();
    const np = next.project ?? projectId;
    if (nq) p.set('q', nq);
    if (np) p.set('project', np);
    setParams(p);
  };

  const projectName = projects?.find((p) => p.id === projectId)?.name;

  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('Search')}</h1>
      </header>
      <form
        role="search"
        className="search-form card"
        onSubmit={(e) => {
          e.preventDefault();
          update({ q: text });
        }}
      >
        <div className="field search-q">
          <label htmlFor="search-q">{t('Search proofs, comments and PDF text')}</label>
          <input
            id="search-q"
            type="search"
            value={text}
            maxLength={200}
            autoFocus={!q}
            onChange={(e) => setText(e.target.value)}
            aria-describedby="search-q-hint"
          />
          <div id="search-q-hint" className="field-hint">
            {t('Tip: press {keys} anywhere to jump to a project or proof.', {
              keys: switcherKeys(),
            })}
          </div>
        </div>
        <div className="field search-project">
          <label htmlFor="search-project">{t('Project')}</label>
          <select
            id="search-project"
            value={projectId}
            onChange={(e) => update({ q: text, project: e.target.value })}
          >
            <option value="">{t('All projects')}</option>
            {(projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.status === 'archived' ? t('{name} (archived)', { name: p.name }) : p.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn btn-primary" disabled={!text.trim()}>
          <Search size={16} strokeWidth={1.75} aria-hidden="true" /> {t('Search')}
        </button>
      </form>

      <section aria-labelledby="search-results-h" className="stack">
        <h2 id="search-results-h" className="sr-only">
          {t('Results')}
        </h2>
        <div role="status" className={hits ? 'muted small' : 'sr-only'}>
          {hits && q
            ? projectName
              ? plural(
                  hits.length,
                  '{n} result for “{q}” in {project}',
                  '{n} results for “{q}” in {project}',
                  {
                    q,
                    project: projectName,
                  },
                )
              : plural(hits.length, '{n} result for “{q}”', '{n} results for “{q}”', { q })
            : ''}
          {hits &&
            hits.length >= LIMIT &&
            ` ${t('Showing the best {n}. Add words to narrow it down.', { n: LIMIT })}`}
        </div>
        {!q ? (
          <EmptyState
            icon={<Search size={32} strokeWidth={1.5} />}
            title={t('Find any proof, comment or PDF text')}
          >
            {t(
              'Type a few words: a proof’s name, something someone wrote in a comment, or text inside a PDF.',
            )}
          </EmptyState>
        ) : error ? (
          <Alert kind="error">
            {error}{' '}
            <button type="button" className="link-btn" onClick={() => setAttempt((n) => n + 1)}>
              {t('Try again')}
            </button>
          </Alert>
        ) : !hits ? (
          slow ? (
            <Spinner label={t('Searching…')} />
          ) : null
        ) : hits.length === 0 ? (
          <EmptyState
            icon={<Search size={32} strokeWidth={1.5} />}
            title={t('Nothing matches “{q}”', { q })}
            action={
              projectId ? (
                <button type="button" className="btn" onClick={() => update({ project: '' })}>
                  {t('Search all projects')}
                </button>
              ) : undefined
            }
          >
            {projectId
              ? t('Check the spelling, try fewer words, or search all projects.')
              : t(
                  'Check the spelling or try fewer words. Search covers proofs in your projects and the reviews you’re part of.',
                )}
          </EmptyState>
        ) : (
          <ol className="search-results">
            {hits.map((h, i) => (
              <li key={hitKey(h, i)} className="search-result">
                <HitIcon hit={h} size={18} />
                <div className="search-result-body">
                  <Link to={hitHref(h)} className="search-result-title">
                    {hitTitle(h)}
                  </Link>
                  <div className="search-result-meta">
                    <span className="tag">{hitKindLabel(h)}</span>
                    <span>
                      {t('{project} › {proof}', { project: h.projectName, proof: h.proofName })}
                    </span>
                    {h.versionNumber !== null && <span>{t('v{n}', { n: h.versionNumber })}</span>}
                    {h.kind === 'page' && h.page !== null && (
                      <span>{t('page {n}', { n: h.page + 1 })}</span>
                    )}
                    {h.kind === 'comment' && h.threadNumber !== null && (
                      <span>{t('comment {n}', { n: h.threadNumber })}</span>
                    )}
                  </div>
                  {h.snippet && (
                    <p className="search-result-snippet">
                      <Snippet hit={h} />
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
