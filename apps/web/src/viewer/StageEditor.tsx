// SPDX-License-Identifier: AGPL-3.0-only
// The parts of the review sheet (PRD D-2, D-3): a reviewer picker (people or emails; unknown
// emails become guests) and the editor for ordered review stages, each with its reviewers, rule,
// deadline, auto-start and lock on approval. Stages that have run keep their place and history.
import { useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react';
import {
  ruleLabel,
  type ReviewState,
  type Rule,
  type StageStatus,
  type TemplateStage,
} from '@opensuite/proof-shared';
import { useDirectory } from '../lib/directory';
import { plural, t } from '../lib/i18n';
import { useStore } from '../lib/store';

export interface Pick {
  /** `user:<id>` or `email:<address>`, or `guest:<id>` for guests already on the proof. */
  key: string;
  userId?: string;
  email?: string;
  label: string;
  guest: boolean;
  decides: boolean;
}

export interface StageDraft {
  key: string;
  /** Set for stages that already exist on this proof. */
  id?: string;
  status?: StageStatus;
  name: string;
  rule: Rule;
  quorum: number;
  deadlineHours: number | null;
  autoStart: boolean;
  lockOnApprove: boolean;
  picks: Pick[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let seq = 0;
export const draftKey = () => `s${++seq}`;

/** Stages that have run (or are running) can't move or be removed. */
export const isFixed = (s: StageDraft) =>
  s.status === 'complete' || s.status === 'skipped' || s.status === 'active';
export const isFinished = (s: StageDraft) => s.status === 'complete' || s.status === 'skipped';

export function newStage(name: string): StageDraft {
  return {
    key: draftKey(),
    name,
    rule: 'all',
    quorum: 2,
    deadlineHours: null,
    autoStart: true,
    lockOnApprove: false,
    picks: [],
  };
}

/** The proof's stages and reviewers as drafts (the review sheet edits them). */
export function draftsFromReview(review: ReviewState): StageDraft[] {
  return review.stages.map((s) => ({
    key: draftKey(),
    id: s.id,
    status: s.status,
    name: s.name,
    rule: s.rule,
    quorum: s.quorumN ?? 2,
    deadlineHours: s.deadlineHours,
    autoStart: s.autoStart,
    lockOnApprove: s.lockOnApprove,
    picks: review.participants
      .filter((p) => p.role !== 'viewer' && p.stagePosition === s.position)
      .map((p) => ({
        key: `${p.person.type}:${p.person.id}`,
        ...(p.person.type === 'user'
          ? { userId: p.person.id }
          : { email: p.person.email ?? undefined }),
        label: p.person.name,
        guest: p.person.type === 'guest',
        decides: p.role === 'decision_maker',
      })),
  }));
}

/** A template's stages as drafts; people are named from the directory. */
export function draftsFromTemplate(
  stages: TemplateStage[],
  users: Record<string, { displayName: string; deactivated?: boolean }>,
): StageDraft[] {
  return stages.map((s) => ({
    key: draftKey(),
    name: s.name,
    rule: s.rule,
    quorum: s.quorumN ?? 2,
    deadlineHours: s.deadlineHours,
    autoStart: s.autoStart,
    lockOnApprove: s.lockOnApprove,
    picks: s.reviewers
      .filter((r) => (r.userId ? users[r.userId] && !users[r.userId]!.deactivated : !!r.email))
      .map((r) => ({
        key: r.userId ? `user:${r.userId}` : `email:${r.email}`,
        ...(r.userId ? { userId: r.userId } : { email: r.email }),
        label: r.userId ? users[r.userId]!.displayName : (r.name ?? r.email!),
        guest: !r.userId,
        decides: r.role === 'decision_maker',
      })),
  }));
}

export const reviewerSpec = (p: Pick, allowDownload: boolean) => ({
  ...(p.userId ? { userId: p.userId } : { email: p.email }),
  role: p.decides ? 'decision_maker' : 'reviewer',
  allowDownload: p.guest && allowDownload,
});

export function stageSpec(s: StageDraft, allowDownload: boolean) {
  return {
    ...(s.id ? { id: s.id } : {}),
    name: s.name.trim() || t('Review'),
    rule: s.rule,
    quorumN: s.rule === 'quorum' ? s.quorum : null,
    deadlineHours: s.deadlineHours,
    autoStart: s.autoStart,
    lockOnApprove: s.lockOnApprove,
    reminders: null,
    reviewers: isFinished(s) ? [] : s.picks.map((p) => reviewerSpec(p, allowDownload)),
  };
}

/** What's missing before the stages can be saved, in plain words (null when fine). */
export function stagesProblem(stages: StageDraft[]): string | null {
  for (const s of stages) {
    if (isFinished(s)) continue;
    if (s.rule === 'decision_maker' && !s.picks.some((p) => p.decides))
      return t('Tick “Decides” next to the person who makes the decision in “{stage}”.', {
        stage: s.name || t('Review'),
      });
  }
  if (!stages.some((s) => !isFinished(s) && s.picks.length)) return t('Add at least one reviewer.');
  return null;
}

export function ReviewerPicker({
  picks,
  onChange,
  exclude,
  label,
}: {
  picks: Pick[];
  onChange: (p: Pick[]) => void;
  /** People already reviewing in another stage. */
  exclude: Set<string>;
  label: string;
}) {
  const id = useId();
  const users = useDirectory((s) => s.users);
  const me = useStore((s) => s.me);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return Object.values(users)
      .filter((u) => !u.deactivated && !u.isBot && u.id !== me?.id)
      .filter((u) => !picks.some((p) => p.userId === u.id) && !exclude.has(`user:${u.id}`))
      .filter((u) => u.displayName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
      .slice(0, 6);
  }, [query, users, picks, me?.id, exclude]);

  const choose = (u: { id: string; displayName: string }) => {
    onChange([
      ...picks,
      { key: `user:${u.id}`, userId: u.id, label: u.displayName, guest: false, decides: false },
    ]);
    setQuery('');
    setActive(0);
  };
  const addEmail = () => {
    const e = query.trim().toLowerCase();
    if (!EMAIL.test(e) || picks.some((p) => p.email === e)) return;
    const known = Object.values(users).find((u) => u.email.toLowerCase() === e);
    const pick: Pick = known
      ? {
          key: `user:${known.id}`,
          userId: known.id,
          label: known.displayName,
          guest: false,
          decides: false,
        }
      : { key: `email:${e}`, email: e, label: e, guest: true, decides: false };
    if (exclude.has(pick.key)) return;
    onChange([...picks, pick]);
    setQuery('');
  };

  return (
    <div className="stack-tight">
      <label htmlFor={`${id}-input`}>{label}</label>
      {picks.length > 0 && (
        <ul className="chips" aria-label={t('Chosen reviewers')}>
          {picks.map((p) => (
            <li key={p.key} className="chip">
              <span>{p.label}</span>
              {p.guest && <span className="tag tag-guest">{t('Guest')}</span>}
              <label className="row small">
                <input
                  type="checkbox"
                  aria-label={t('{name} decides', { name: p.label })}
                  checked={p.decides}
                  onChange={(e) =>
                    onChange(
                      picks.map((x) => (x.key === p.key ? { ...x, decides: e.target.checked } : x)),
                    )
                  }
                />
                {t('Decides')}
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label={t('Remove {name}', { name: p.label })}
                onClick={() => onChange(picks.filter((x) => x.key !== p.key))}
              >
                <X size={14} strokeWidth={1.75} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        id={`${id}-input`}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={matches.length > 0}
        aria-controls={matches.length ? `${id}-options` : undefined}
        aria-activedescendant={matches.length ? `${id}-opt-${active}` : undefined}
        aria-describedby={`${id}-hint`}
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
      <div id={`${id}-hint`} className="field-hint">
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
          id={`${id}-options`}
          role="listbox"
          className="options"
          aria-label={t('Matching people')}
        >
          {matches.map((u, i) => (
            <li
              key={u.id}
              id={`${id}-opt-${i}`}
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
  );
}

const STATUS_LABEL: Record<StageStatus, () => string> = {
  pending: () => t('Not started'),
  active: () => t('In progress'),
  complete: () => t('Finished'),
  skipped: () => t('Skipped'),
};

export function RuleFields({
  stage,
  onChange,
}: {
  stage: StageDraft;
  onChange: (s: StageDraft) => void;
}) {
  return (
    <>
      <label className="stack-tight">
        {t('Who decides')}
        <select
          value={stage.rule}
          onChange={(e) => onChange({ ...stage, rule: e.target.value as Rule })}
        >
          {(['all', 'any', 'decision_maker', 'quorum'] as const).map((r) => (
            <option key={r} value={r}>
              {r === 'quorum' ? t('A number of approvals') : ruleLabel(r)}
            </option>
          ))}
        </select>
      </label>
      {stage.rule === 'quorum' && (
        <label className="stack-tight">
          {t('Approvals needed')}
          <input
            type="number"
            min={1}
            max={100}
            value={stage.quorum}
            onChange={(e) =>
              onChange({ ...stage, quorum: Math.max(1, Number(e.target.value) || 1) })
            }
          />
        </label>
      )}
    </>
  );
}

/** Ordered stages. The first stage's due date comes from the sheet; later ones use a deadline. */
export function StagesEditor({
  stages,
  onChange,
  say,
}: {
  stages: StageDraft[];
  onChange: (s: StageDraft[]) => void;
  say: (text: string) => void;
}) {
  const update = (i: number, s: StageDraft) => onChange(stages.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...stages];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange(next);
    say(t('Moved “{stage}” to position {n}', { stage: stages[i]!.name, n: i + d + 1 }));
    requestAnimationFrame(() =>
      document.getElementById(`stage-${stages[i]!.key}`)?.querySelector('legend')?.focus(),
    );
  };
  const others = (i: number) =>
    new Set(stages.flatMap((s, j) => (j === i ? [] : s.picks.map((p) => p.key))));

  return (
    <ol className="stage-list stack">
      {stages.map((s, i) => {
        const finished = isFinished(s);
        const fixed = isFixed(s);
        const canMoveUp = !fixed && i > 0 && !isFixed(stages[i - 1]!);
        const canMoveDown = !fixed && i < stages.length - 1;
        return (
          <li key={s.key} id={`stage-${s.key}`}>
            <fieldset className="stage-card stack-tight">
              <legend tabIndex={-1}>
                {t('Stage {n}', { n: i + 1 })}
                {s.status && s.status !== 'pending' && (
                  <span className="tag">{STATUS_LABEL[s.status]()}</span>
                )}
              </legend>
              <div className="row wrap">
                <label className="stack-tight grow">
                  {t('Stage name')}
                  <input
                    value={s.name}
                    maxLength={80}
                    disabled={finished}
                    onChange={(e) => update(i, { ...s, name: e.target.value })}
                  />
                </label>
                {!fixed && (
                  <span className="row stage-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={!canMoveUp}
                      aria-label={t('Move “{stage}” earlier', { stage: s.name })}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp size={16} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={!canMoveDown}
                      aria-label={t('Move “{stage}” later', { stage: s.name })}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown size={16} strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={stages.length === 1}
                      aria-label={t('Remove stage “{stage}”', { stage: s.name })}
                      onClick={() => {
                        const near = stages[i - 1] ?? stages[i + 1];
                        onChange(stages.filter((_, j) => j !== i));
                        say(t('Removed stage “{stage}”', { stage: s.name }));
                        requestAnimationFrame(() =>
                          document
                            .getElementById(`stage-${near?.key}`)
                            ?.querySelector('legend')
                            ?.focus(),
                        );
                      }}
                    >
                      <Trash2 size={16} strokeWidth={1.75} />
                    </button>
                  </span>
                )}
              </div>
              {finished ? (
                <p className="small muted">
                  {t('This stage has finished; its reviewers and decisions stay as they are.')}
                </p>
              ) : (
                <>
                  <ReviewerPicker
                    label={t('Reviewers in “{stage}”', { stage: s.name || t('this stage') })}
                    picks={s.picks}
                    exclude={others(i)}
                    onChange={(picks) => update(i, { ...s, picks })}
                  />
                  <RuleFields stage={s} onChange={(x) => update(i, x)} />
                  {i > 0 && (
                    <label className="stack-tight">
                      {t('Deadline (hours after the stage starts, optional)')}
                      <input
                        type="number"
                        min={1}
                        max={8760}
                        value={s.deadlineHours ?? ''}
                        onChange={(e) =>
                          update(i, {
                            ...s,
                            deadlineHours: e.target.value
                              ? Math.max(1, Number(e.target.value))
                              : null,
                          })
                        }
                      />
                    </label>
                  )}
                  {i > 0 && s.status !== 'active' && (
                    <label className="row small">
                      <input
                        type="checkbox"
                        checked={s.autoStart}
                        onChange={(e) => update(i, { ...s, autoStart: e.target.checked })}
                      />
                      {t('Start when the stage before is approved')}
                    </label>
                  )}
                  {i === stages.length - 1 && (
                    <label className="row small">
                      <input
                        type="checkbox"
                        checked={s.lockOnApprove}
                        onChange={(e) => update(i, { ...s, lockOnApprove: e.target.checked })}
                      />
                      {t('Lock the proof once it’s approved')}
                    </label>
                  )}
                </>
              )}
            </fieldset>
          </li>
        );
      })}
    </ol>
  );
}
