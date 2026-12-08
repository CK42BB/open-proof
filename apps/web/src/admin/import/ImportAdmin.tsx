// SPDX-License-Identifier: AGPL-3.0-only
// Administration → Import (PRD §6.13, M-1, M-5): bring projects in from a .zip or folder export,
// or from Ziflow or Frame.io with the customer's own credential. Preview first (what comes
// across, who becomes a guest, what can't come across), then run, read the report, and undo.
// Vendor names here are nominative ("Import from Ziflow"): this path is on the brand allowlist.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { Archive, Upload } from 'lucide-react';
import { product } from '@opensuite/brand';
import {
  type ImportPreview,
  type ImportRun,
  type ImportSource,
  type ImportStatus,
  type Project,
  type User,
} from '@opensuite/proof-shared';
import { api, ApiError, errorMessage } from '../../lib/api';
import { fullTime, relativeTime } from '../../lib/format';
import { plural, t } from '../../lib/i18n';
import { toast, toastError } from '../../lib/store';
import { Alert, ConfirmDialog, Field, Spinner } from '../../components/ui';
import { LoadError, useLoad } from '../common';

/** Hints for the services the server offers (GET /imports/sources decides which appear). */
const SOURCE_HINTS: Record<string, () => string> = {
  ziflow: () =>
    t('Proofs, versions, comments and decisions, with an API key from your Ziflow account.'),
  frameio: () =>
    t(
      'Projects, version stacks and comments, with an access token from your own Adobe Developer Console credential.',
    ),
};

interface SourceInfo {
  id: string;
  name: string;
}

const STATUS_LABELS: Record<ImportStatus, () => string> = {
  preparing: () => t('Reading the source…'),
  ready: () => t('Ready to import'),
  running: () => t('Importing…'),
  done: () => t('Imported'),
  failed: () => t('Stopped'),
  undoing: () => t('Undoing…'),
  undone: () => t('Undone'),
};

const BUSY: ImportStatus[] = ['preparing', 'running', 'undoing'];

const size = (n: number) =>
  n >= 1024 ** 3
    ? t('{n} GB', { n: (n / 1024 ** 3).toFixed(1) })
    : t('{n} MB', { n: Math.max(0.1, n / 1024 ** 2).toFixed(1) });

function useSources() {
  const { data } = useLoad<SourceInfo[]>('/imports/sources');
  const name = (id: string) =>
    id === 'archive' ? t('Archive (.zip)') : (data?.find((x) => x.id === id)?.name ?? id);
  return { list: data ?? [], name };
}

export function ImportAdmin() {
  return (
    <Routes>
      <Route index element={<ImportHome />} />
      <Route path=":id" element={<ImportDetail />} />
    </Routes>
  );
}

function ImportHome() {
  const { data, error, reload } = useLoad<ImportRun[]>('/imports');
  const sources = useSources();
  return (
    <div className="stack">
      <StartImport />
      <section className="card" aria-labelledby="imports-h">
        <h2 id="imports-h">{t('Past imports')}</h2>
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Spinner label={t('Loading imports…')} />
        ) : !data.length ? (
          <p className="muted">{t('Nothing imported yet.')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('Import')}</th>
                <th scope="col">{t('From')}</th>
                <th scope="col">{t('Status')}</th>
                <th scope="col">{t('Started')}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/admin/import/${r.id}`}>{r.name}</Link>
                  </td>
                  <td>{sources.name(r.source)}</td>
                  <td>{STATUS_LABELS[r.status]()}</td>
                  <td>
                    <time dateTime={r.createdAt} title={fullTime(r.createdAt)}>
                      {relativeTime(r.createdAt)}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

/** POST the archive as the raw body, with upload progress (fetch can't report it). */
function uploadArchive(file: File, onProgress: (f: number) => void) {
  return new Promise<ImportRun>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      'POST',
      `/api/v1/imports/archive?name=${encodeURIComponent(file.name.replace(/\.zip$/i, ''))}`,
    );
    xhr.setRequestHeader(product.csrfHeader, '1');
    xhr.setRequestHeader('Content-Type', 'application/zip');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: { message?: string; error?: string } & Partial<ImportRun> = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status === 201) resolve(body as ImportRun);
      else
        reject(
          new ApiError(
            xhr.status,
            body.error ?? 'error',
            body.message ?? t('Request failed ({status})', { status: xhr.status }),
          ),
        );
    };
    xhr.onerror = () =>
      reject(
        new ApiError(0, 'network', t('The upload stopped. Check your connection and try again.')),
      );
    xhr.send(file);
  });
}

function StartImport() {
  const navigate = useNavigate();
  const [source, setSource] = useState<ImportSource>('archive');
  const sources = useSources();
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [credential, setCredential] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      let run: ImportRun;
      if (source === 'archive') {
        if (!file) throw new Error(t('Choose a .zip file.'));
        setProgress(0);
        run = await uploadArchive(file, setProgress);
      } else {
        run = await api.post<ImportRun>('/imports', {
          source,
          credential,
          ...(source === 'frameio' && refreshToken ? { refreshToken, clientId, clientSecret } : {}),
        });
      }
      navigate(`/admin/import/${run.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  return (
    <section className="card" aria-labelledby="start-h">
      <h2 id="start-h">{t('Import projects')}</h2>
      <p className="muted small">
        {t(
          'You’ll see a preview before anything is created, and you can undo an import afterwards.',
        )}
      </p>
      <form className="stack" onSubmit={submit}>
        <fieldset className="choice-grid">
          <legend className="sr-only">{t('Import from')}</legend>
          {['archive', ...sources.list.map((x) => x.id)].map((s) => (
            <label key={s} className={`choice${source === s ? ' selected' : ''}`}>
              <input
                type="radio"
                name="source"
                checked={source === s}
                onChange={() => setSource(s)}
              />
              <span className="choice-label">
                {s === 'archive'
                  ? t('A .zip of your files')
                  : t('Import from {service}', { service: sources.name(s) })}
              </span>
              <span className="choice-hint">
                {s === 'archive'
                  ? t('Top folders become projects; files named like poster_v2 become versions.')
                  : (SOURCE_HINTS[s]?.() ??
                    t(
                      'Projects, versions and comments, with your own credential for the service.',
                    ))}
              </span>
            </label>
          ))}
        </fieldset>
        {source === 'archive' ? (
          <>
            <label className="field">
              <span>{t('Archive')}</span>
              <input
                type="file"
                accept=".zip,application/zip"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
              <span className="field-hint">
                {t(
                  'Up to 4 GB. For larger exports, ask whoever runs the server to use the command line: {command}',
                  {
                    command: `${product.cliName} import-folder`,
                  },
                )}
              </span>
            </label>
            {progress !== null && (
              <progress className="meter" value={progress} max={1} aria-label={t('Uploading')} />
            )}
          </>
        ) : (
          <>
            <Field
              label={source === 'ziflow' ? t('API key') : t('Access token')}
              type="password"
              autoComplete="off"
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              required
              hint={t(
                'Used only for this import, stored encrypted, and deleted when it finishes (or after 7 days).',
              )}
            />
            {source === 'frameio' && (
              <details>
                <summary>{t('For long imports: let the import renew the token')}</summary>
                <div className="stack">
                  <Field
                    label={t('Refresh token')}
                    type="password"
                    autoComplete="off"
                    value={refreshToken}
                    onChange={(e) => setRefreshToken(e.target.value)}
                  />
                  <Field
                    label={t('Client ID')}
                    autoComplete="off"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                  />
                  <Field
                    label={t('Client secret')}
                    type="password"
                    autoComplete="off"
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                  />
                </div>
              </details>
            )}
          </>
        )}
        {error && <Alert kind="error">{error}</Alert>}
        <div className="row end">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {source === 'archive' ? (
              <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Archive size={16} strokeWidth={1.75} aria-hidden="true" />
            )}{' '}
            {source === 'archive' ? t('Upload and preview') : t('Connect and preview')}
          </button>
        </div>
      </form>
    </section>
  );
}

function useImport(id: string) {
  const [run, setRun] = useState<ImportRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const load = useCallback(() => {
    api.get<ImportRun>(`/imports/${id}`).then(
      (r) => {
        setRun(r);
        setError(null);
        if (BUSY.includes(r.status)) timer.current = window.setTimeout(load, 1500);
      },
      (e: Error) => setError(e.message),
    );
  }, [id]);
  useEffect(() => {
    load();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);
  return { run, setRun, error, load };
}

function ImportDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { run, setRun, error, load } = useImport(id!);
  const [confirm, setConfirm] = useState<'undo' | 'discard' | null>(null);
  const sources = useSources();
  /** The buttons change with the status, so focus goes back to the heading afterwards. */
  const act = async (path: string) => {
    try {
      setRun(await api.post<ImportRun>(`/imports/${id}/${path}`));
      load();
      return true;
    } catch (err) {
      toastError(err);
      return false;
    } finally {
      requestAnimationFrame(() => document.getElementById('run-h')?.focus());
    }
  };
  if (error) return <LoadError message={error} retry={load} />;
  if (!run) return <Spinner label={t('Loading import…')} />;
  return (
    <div className="stack">
      <p>
        <Link to="/admin/import">{t('All imports')}</Link>
      </p>
      <section className="card" aria-labelledby="run-h" aria-busy={BUSY.includes(run.status)}>
        <div className="row wrap">
          <h2 id="run-h" className="grow" tabIndex={-1}>
            {run.name}
          </h2>
          <span className="tag">{sources.name(run.source)}</span>
        </div>
        <p role="status">{STATUS_LABELS[run.status]()}</p>
        {BUSY.includes(run.status) && (
          <>
            <progress
              className="meter"
              value={run.progress.total ? run.progress.done : undefined}
              max={run.progress.total || undefined}
              aria-label={STATUS_LABELS[run.status]()}
            />
            {run.progress.current && <p className="muted small truncate">{run.progress.current}</p>}
          </>
        )}
        {run.error && <Alert kind="error">{run.error}</Alert>}
        <div className="row wrap">
          {run.status === 'ready' && (
            <button type="button" className="btn btn-primary" onClick={() => void act('run')}>
              {t('Import now')}
            </button>
          )}
          {run.status === 'failed' && run.preview && (
            <button type="button" className="btn btn-primary" onClick={() => void act('run')}>
              {run.startedAt ? t('Continue the import') : t('Try again')}
            </button>
          )}
          {(run.status === 'done' || (run.status === 'failed' && run.startedAt)) && (
            <button type="button" className="btn" onClick={() => setConfirm('undo')}>
              {t('Undo this import')}
            </button>
          )}
          {(['ready', 'undone'].includes(run.status) ||
            (run.status === 'failed' && !run.startedAt)) && (
            <button
              type="button"
              className="btn btn-danger-text"
              onClick={() => setConfirm('discard')}
            >
              {t('Discard')}
            </button>
          )}
        </div>
      </section>
      {run.status === 'ready' && run.preview && (
        <PreviewEditor run={run} preview={run.preview} onChanged={setRun} />
      )}
      {run.report && <Report run={run} />}
      {confirm === 'undo' && (
        <ConfirmDialog
          title={t('Undo {name}?', { name: run.name })}
          confirmLabel={t('Undo import')}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            if (await act('undo')) toast(t('The import was undone'));
          }}
        >
          {t(
            'Everything this import created is removed: its projects, proofs, comments and decisions, and guests nobody else invited. Anything people added since is removed with them. This can’t be undone.',
          )}
        </ConfirmDialog>
      )}
      {confirm === 'discard' && (
        <ConfirmDialog
          title={t('Discard {name}?', { name: run.name })}
          confirmLabel={t('Discard')}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await api.del(`/imports/${run.id}`);
              navigate('/admin/import');
            } catch (err) {
              toastError(err);
              setConfirm(null);
            }
          }}
        >
          {run.status === 'undone'
            ? t('The record of this import is deleted. What it created was already removed.')
            : t('The uploaded file and saved credential are deleted. Nothing was imported.')}
        </ConfirmDialog>
      )}
    </div>
  );
}

function PreviewEditor({
  run,
  preview,
  onChanged,
}: {
  run: ImportRun;
  preview: ImportPreview;
  onChanged: (r: ImportRun) => void;
}) {
  const users = useLoad<User[]>('/admin/users');
  const projects = useLoad<{ items: Project[] }>('/projects');
  const [patterns, setPatterns] = useState(preview.versionPatterns.join('\n'));
  const [into, setInto] = useState('');
  const patch = async (body: Record<string, unknown>) => {
    try {
      onChanged(await api.patch<ImportRun>(`/imports/${run.id}`, body));
    } catch (err) {
      toastError(err);
    }
  };
  const selected = preview.projects.filter((p) => p.selected).map((p) => p.sourceId);
  const totals = preview.projects
    .filter((p) => p.selected)
    .reduce(
      (a, p) => ({
        proofs: a.proofs + p.proofs,
        versions: a.versions + p.versions,
        comments: a.comments + p.comments,
        decisions: a.decisions + p.decisions,
      }),
      { proofs: 0, versions: 0, comments: 0, decisions: 0 },
    );
  const tooBig = preview.freeBytes !== null && preview.bytes > preview.freeBytes;
  const people = (users.data ?? []).filter((u) => u.role !== 'bot' && !u.deactivated);
  return (
    <>
      <section className="card" aria-labelledby="preview-h">
        <h2 id="preview-h">{t('Preview')}</h2>
        <p>
          {t(
            '{proofs} proofs with {versions} versions, {comments} comments and {decisions} decisions ({size}).',
            {
              ...totals,
              size: size(preview.bytes),
            },
          )}
        </p>
        {tooBig && (
          <Alert kind="error">
            {t(
              'That’s more than the {free} free on the server. Choose fewer projects, or ask whoever runs the server for more space.',
              {
                free: size(preview.freeBytes!),
              },
            )}
          </Alert>
        )}
        <fieldset className="stack-tight">
          <legend>{t('Projects to import')}</legend>
          {preview.projects.map((p) => (
            <div key={p.sourceId} className="stack-tight">
              <label className="row">
                <input
                  type="checkbox"
                  checked={p.selected}
                  onChange={(e) =>
                    void patch({
                      projects: e.target.checked
                        ? [...selected, p.sourceId]
                        : selected.filter((x) => x !== p.sourceId),
                    })
                  }
                />
                <span className="grow">
                  <strong>{p.name}</strong>{' '}
                  <span className="muted small">
                    {t('{proofs} proofs, {versions} versions, {comments} comments', {
                      proofs: p.proofs,
                      versions: p.versions,
                      comments: p.comments,
                    })}{' '}
                    · {size(p.bytes)}
                  </span>
                </span>
              </label>
              {run.source === 'archive' && p.sample.length > 0 && (
                <details className="small">
                  <summary>{t('Check how files were grouped')}</summary>
                  <ul>
                    {p.sample.map((s) => (
                      <li key={`${s.folder}/${s.name}`}>
                        {s.folder ? `${s.folder} / ` : ''}
                        <strong>{s.name}</strong>: {s.versions.join(', ')}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
        </fieldset>
        {run.source === 'archive' && (
          <form
            className="stack-tight"
            onSubmit={(e) => {
              e.preventDefault();
              void patch({
                versionPatterns: patterns
                  .split('\n')
                  .map((x) => x.trim())
                  .filter(Boolean),
              });
            }}
          >
            <label className="field">
              <span>{t('Version patterns (advanced)')}</span>
              <textarea
                className="code-line"
                rows={3}
                value={patterns}
                onChange={(e) => setPatterns(e.target.value)}
              />
              <span className="field-hint">
                {t(
                  'One regular expression per line, matched against file names without the extension. Each needs a (?<name>…) group and a (?<n>…) group.',
                )}
              </span>
            </label>
            <div>
              <button type="submit" className="btn btn-sm">
                {t('Group again')}
              </button>
            </div>
          </form>
        )}
        <label className="field">
          <span>{t('Where')}</span>
          <select
            value={into}
            onChange={(e) => {
              setInto(e.target.value);
              void patch({ intoProjectId: e.target.value || null });
            }}
            aria-describedby="where-hint"
          >
            <option value="">{t('A new project for each one')}</option>
            {projects.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {t('Into “{name}”, one folder each', { name: p.name })}
              </option>
            ))}
          </select>
          <span id="where-hint" className="field-hint">
            {t('You’re added as a manager of new projects. Add the rest of the team afterwards.')}
          </span>
        </label>
      </section>

      {preview.people.length > 0 && (
        <section className="card" aria-labelledby="people-h">
          <h2 id="people-h">{t('People')}</h2>
          <p className="muted small">
            {t(
              'Comments and decisions keep their authors. People with an account here are matched by email; everyone else becomes a guest. Guests get no email from the import.',
            )}
          </p>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('In the source')}</th>
                <th scope="col">{t('Here')}</th>
              </tr>
            </thead>
            <tbody>
              {preview.people.map((p) => (
                <tr key={p.key}>
                  <td>
                    <div>{p.name}</div>
                    <div className="muted small">
                      {p.email ?? t('no email address')}
                      {p.internal ? ` · ${t('on the team there')}` : ''}
                    </div>
                  </td>
                  <td>
                    <select
                      aria-label={t('Who {name} is here', { name: p.name })}
                      value={p.mapTo}
                      onChange={(e) =>
                        void patch({ people: { ...mapping(preview), [p.key]: e.target.value } })
                      }
                    >
                      <option value="guest">{t('A guest')}</option>
                      {people.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.displayName} ({u.email})
                        </option>
                      ))}
                    </select>
                    {p.matchedBy === 'email' && (
                      <div className="muted small">{t('Matched by email')}</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {preview.unconvertible.length > 0 && (
        <section className="card" aria-labelledby="lost-h">
          <h2 id="lost-h">{t('What won’t come across')}</h2>
          <ul>
            {preview.unconvertible.map((u) => (
              <li key={`${u.what}-${u.reason}`}>{t('{count} {what}: {reason}', u)}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const CREATED: Record<string, (n: number) => string> = {
  projects: (n) => plural(n, '{n} project', '{n} projects'),
  folders: (n) => plural(n, '{n} folder', '{n} folders'),
  proofs: (n) => plural(n, '{n} proof', '{n} proofs'),
  versions: (n) => plural(n, '{n} version', '{n} versions'),
  threads: (n) => plural(n, '{n} conversation', '{n} conversations'),
  comments: (n) => plural(n, '{n} comment', '{n} comments'),
  decisions: (n) => plural(n, '{n} decision', '{n} decisions'),
  guests: (n) => plural(n, '{n} guest', '{n} guests'),
};

const mapping = (p: ImportPreview) => Object.fromEntries(p.people.map((x) => [x.key, x.mapTo]));

function Report({ run }: { run: ImportRun }) {
  const r = run.report!;
  // A fixed order (projects, folders, proofs, …), whatever order the import counted them in.
  const order = Object.keys(CREATED);
  const created = Object.entries(r.created)
    .filter(([, n]) => n)
    .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  return (
    <section className="card" aria-labelledby="report-h">
      <h2 id="report-h">{t('Report')}</h2>
      {created.length ? (
        <p>
          {t('Created: {list}.', {
            list: created
              .map(([k, n]) => (CREATED[k] ? CREATED[k](n) : t('{n} {what}', { n, what: k })))
              .join(', '),
          })}
        </p>
      ) : (
        <p className="muted">{t('Nothing was created.')}</p>
      )}
      {r.warnings.length > 0 && (
        <>
          <h3>{t('Worth knowing')}</h3>
          <ul>
            {r.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </>
      )}
      {r.skipped.length > 0 && (
        <details>
          <summary>
            {plural(r.skipped.length, '{n} thing was skipped', '{n} things were skipped')}
          </summary>
          <ul>
            {r.skipped.map((s) => (
              <li key={`${s.type}-${s.sourceId}`}>
                <strong>{s.name}</strong>: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      {r.approximate.length > 0 && (
        <details>
          <summary>
            {plural(
              r.approximate.length,
              '{n} comment is placed approximately',
              '{n} comments are placed approximately',
            )}
          </summary>
          <p className="muted small">
            {t(
              'The source didn’t say exactly where these were, so they’re pinned at the centre and marked “approximate”.',
            )}
          </p>
          <ul>
            {r.approximate.map((s) => (
              <li key={s.sourceId}>
                <strong>{s.name}</strong>: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
