// SPDX-License-Identifier: AGPL-3.0-only
// "Send for review" (PRD §10: ≤ 3 clicks from a ready proof): reviewers (people or emails;
// unknown emails become guests), who decides, a due date, a message. When the server can't send
// email, the sign-in links come back here to copy by hand.
import { useMemo, useState } from 'react';
import { Copy, X } from 'lucide-react';
import { ruleLabel, type ReviewState, type Rule } from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { useDirectory } from '../lib/directory';
import { plural, t } from '../lib/i18n';
import { useReview } from '../lib/review';
import { toast, useStore } from '../lib/store';
import { Alert, Modal } from '../components/ui';

interface Pick {
  key: string;
  userId?: string;
  email?: string;
  label: string;
  decides: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function SendForReview({
  proofId,
  mode,
  currentRule,
  onClose,
}: {
  proofId: string;
  mode: 'send' | 'add';
  currentRule?: Rule;
  onClose: () => void;
}) {
  const users = useDirectory((s) => s.users);
  const me = useStore((s) => s.me);
  const emailOn = useStore((s) => s.info?.email ?? false);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [query, setQuery] = useState('');
  const [rule, setRule] = useState<Rule>(currentRule ?? 'all');
  const [quorum, setQuorum] = useState(2);
  const [due, setDue] = useState('');
  const [message, setMessage] = useState('');
  const [allowDownload, setAllowDownload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<Array<{ email: string; name: string; url: string }> | null>(
    null,
  );

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return Object.values(users)
      .filter((u) => !u.deactivated && !u.isBot && u.id !== me?.id)
      .filter((u) => !picks.some((p) => p.userId === u.id))
      .filter((u) => u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
      .slice(0, 6);
  }, [query, users, picks, me?.id]);

  const [active, setActive] = useState(0);
  const choose = (u: { id: string; displayName: string }) => {
    setPicks([...picks, { key: u.id, userId: u.id, label: u.displayName, decides: false }]);
    setQuery('');
    setActive(0);
  };

  const addEmail = () => {
    const e = query.trim().toLowerCase();
    if (!EMAIL.test(e) || picks.some((p) => p.email === e)) return;
    const known = Object.values(users).find((u) => u.email.toLowerCase() === e);
    setPicks([
      ...picks,
      known
        ? { key: known.id, userId: known.id, label: known.displayName, decides: false }
        : { key: e, email: e, label: e, decides: false },
    ]);
    setQuery('');
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    const reviewers = picks.map((p) => ({
      ...(p.userId ? { userId: p.userId } : { email: p.email }),
      role: p.decides ? 'decision_maker' : 'reviewer',
      allowDownload: !p.userId && allowDownload,
    }));
    try {
      const r =
        mode === 'send'
          ? await api.post<{ review: ReviewState; links: typeof links }>(
              `/proofs/${proofId}/review`,
              {
                reviewers,
                rule,
                quorumN: rule === 'quorum' ? quorum : null,
                dueAt: due ? new Date(due).toISOString() : null,
                message,
              },
            )
          : await api.post<{ review: ReviewState; links: typeof links }>(
              `/proofs/${proofId}/participants`,
              { reviewers, message },
            );
      useReview.getState().setReview(r.review);
      void useReview
        .getState()
        .loadPeople()
        .catch(() => {});
      if (r.links?.length) setLinks(r.links);
      else {
        toast(mode === 'send' ? t('Sent for review') : t('Reviewers added'));
        onClose();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (links)
    return (
      <Modal
        title={t('Copy these review links')}
        onClose={onClose}
        footer={
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {t('Done')}
          </button>
        }
      >
        <Alert>
          {t(
            'This server can’t send email, so send each person their own link yourself. Links work once and for 7 days. People who sign in this way confirm their email with a code before they decide.',
          )}
        </Alert>
        <ul className="link-list stack-tight">
          {links.map((l) => (
            <li key={l.email} className="row">
              <span className="grow truncate">{l.email}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(l.url)
                    .then(() => toast(t('Link for {email} copied', { email: l.email })))
                    .catch(() => {})
                }
              >
                <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Copy link')}
              </button>
            </li>
          ))}
        </ul>
      </Modal>
    );

  const needsDm = rule === 'decision_maker' && !picks.some((p) => p.decides);
  return (
    <Modal
      title={mode === 'send' ? t('Send for review') : t('Add reviewers')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || (mode === 'add' && !picks.length) || needsDm}
            onClick={() => void submit()}
          >
            {mode === 'send' ? t('Send') : t('Add')}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="stack-tight">
          <label htmlFor="reviewer-input">{t('Reviewers')}</label>
          {picks.length > 0 && (
            <ul className="chips" aria-label={t('Chosen reviewers')}>
              {picks.map((p) => (
                <li key={p.key} className="chip">
                  <span>{p.label}</span>
                  {!p.userId && <span className="tag tag-guest">{t('Guest')}</span>}
                  <label className="row small">
                    <input
                      type="checkbox"
                      checked={p.decides}
                      onChange={(e) =>
                        setPicks(
                          picks.map((x) =>
                            x.key === p.key ? { ...x, decides: e.target.checked } : x,
                          ),
                        )
                      }
                    />
                    {t('Decides')}
                  </label>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={t('Remove {name}', { name: p.label })}
                    onClick={() => setPicks(picks.filter((x) => x.key !== p.key))}
                  >
                    <X size={14} strokeWidth={1.75} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            id="reviewer-input"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={matches.length > 0}
            aria-controls={matches.length ? 'reviewer-options' : undefined}
            aria-activedescendant={matches.length ? `reviewer-opt-${active}` : undefined}
            aria-describedby="reviewer-hint"
            autoComplete="off"
            value={query}
            placeholder={t('Name or email')}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && matches.length) {
                e.preventDefault();
                setActive((active + 1) % matches.length);
              } else if (e.key === 'ArrowUp' && matches.length) {
                e.preventDefault();
                setActive((active - 1 + matches.length) % matches.length);
              } else if (e.key === 'Escape' && query) {
                // Clear the suggestions, not the whole sheet.
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              } else if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                const pick = matches[active];
                if (pick && !EMAIL.test(query.trim())) choose(pick);
                else addEmail();
              }
            }}
            onBlur={() => EMAIL.test(query.trim()) && addEmail()}
          />
          <div id="reviewer-hint" className="field-hint">
            {t(
              'Pick people from your team, or type any email. People without an account review as guests.',
            )}
          </div>
          <div className="sr-only" aria-live="polite">
            {query.trim() && !EMAIL.test(query.trim())
              ? plural(matches.length, '{n} person matches', '{n} people match')
              : ''}
          </div>
          {matches.length > 0 && (
            <ul
              id="reviewer-options"
              role="listbox"
              className="options"
              aria-label={t('Matching people')}
            >
              {matches.map((u, i) => (
                <li
                  key={u.id}
                  id={`reviewer-opt-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={i === active ? 'active' : ''}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(u);
                  }}
                >
                  {u.displayName} <span className="muted small">{u.email}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {mode === 'send' && (
          <>
            <label className="stack-tight">
              {t('Who decides')}
              <select value={rule} onChange={(e) => setRule(e.target.value as Rule)}>
                {(['all', 'any', 'decision_maker', 'quorum'] as const).map((r) => (
                  <option key={r} value={r}>
                    {r === 'quorum' ? t('A number of approvals') : ruleLabel(r)}
                  </option>
                ))}
              </select>
            </label>
            {rule === 'quorum' && (
              <label className="stack-tight">
                {t('Approvals needed')}
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={quorum}
                  onChange={(e) => setQuorum(Math.max(1, Number(e.target.value) || 1))}
                />
              </label>
            )}
            {needsDm && (
              <p className="field-hint">
                {t('Tick “Decides” next to the person who makes the decision.')}
              </p>
            )}
            <label className="stack-tight">
              {t('Due (optional)')}
              <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
            </label>
          </>
        )}
        <label className="stack-tight">
          {t('Message (optional)')}
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder={t('What changed, and what should they look at?')}
          />
        </label>
        {picks.some((p) => !p.userId) && (
          <label className="row small">
            <input
              type="checkbox"
              checked={allowDownload}
              onChange={(e) => setAllowDownload(e.target.checked)}
            />
            {t('Guests can download the original file')}
          </label>
        )}
        {!emailOn && picks.some((p) => !p.userId) && (
          <p className="field-hint">
            {t(
              'Email isn’t set up on this server, so you’ll get a link to send each guest yourself.',
            )}
          </p>
        )}
        {error && <Alert kind="error">{error}</Alert>}
      </div>
    </Modal>
  );
}
