// SPDX-License-Identifier: AGPL-3.0-only
// The comments panel: the full, list-based equivalent of the canvas (PRD A-10). Every action
// on a pin can be done here: read, reply, edit, delete, resolve, reopen, jump to it.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CornerDownRight,
  Lock,
  MessageSquare,
  RotateCcw,
} from 'lucide-react';
import {
  positionOrder,
  type Comment,
  type PrincipalType,
  type Thread,
  type ThreadVisibility,
} from '@opensuite/proof-shared';
import { api, errorMessage } from '../lib/api';
import { fullTime, relativeTime } from '../lib/format';
import { plural, t } from '../lib/i18n';
import { useReview } from '../lib/review';
import { toastError } from '../lib/store';
import { Avatar } from '../components/ui';
import { MentionTextarea } from '../components/MentionTextarea';
import { RichText } from '../components/RichText';
import { mentionsIn } from '../lib/mentions';
import { useStore } from '../lib/store';

/** People who can be mentioned on this proof (everyone on it but you). */
function useMentionable() {
  const people = useReview((s) => s.people);
  const me = useStore((s) => s.me);
  return useMemo(
    () => Object.values(people).filter((p) => !(me && p.type === 'user' && p.id === me.id)),
    [people, me],
  );
}

export type Sort = 'position' | 'newest' | 'oldest';

const focusSoon = (selector: string) =>
  requestAnimationFrame(() => (document.querySelector(selector) as HTMLElement | null)?.focus());

/** What the caller may do here (from the server's review state). */
export interface Caps {
  canComment: boolean;
  canCommentInternal: boolean;
  /** Resolve, reopen, change visibility. */
  canTriage: boolean;
  /** Org admins may delete anyone's comment. */
  orgAdmin: boolean;
}

export interface Who {
  type: PrincipalType;
  id: string;
}

export interface PanelProps {
  threads: Thread[];
  selected: string | null;
  onSelect: (t: Thread) => void;
  viewer: Who;
  nameFor: (type: PrincipalType, id: string | null) => string;
  caps: Caps;
  /** Shorthand for caps.canComment. */
  canComment: boolean;
  isPdf: boolean;
  page: number;
  versionId: string;
  /** Video and audio: time labels, and the moment a new general comment is anchored to. */
  time?: TimeContext;
  /** Offered once every comment is resolved (PRD §10 "Creator works the feedback"). */
  onNewVersion?: () => void;
}

export interface TimeContext {
  label: (th: Thread) => string | null;
  /** Where a general comment posted now would sit, with its label. */
  anchor: () => {
    frames?: { start: number; end: number };
    ms?: { start: number; end: number };
    label: string;
  };
}

/** Video and audio threads sort by time; untimed ones (general comments) come first. */
const timeKey = (th: Thread) => th.frames?.start ?? th.ms?.start ?? -1;

export const sortThreads = (list: Thread[], sort: Sort) =>
  [...list].sort((a, b) =>
    sort === 'newest'
      ? b.createdAt.localeCompare(a.createdAt)
      : sort === 'oldest'
        ? a.createdAt.localeCompare(b.createdAt)
        : (a.frames || a.ms || b.frames || b.ms ? timeKey(a) - timeKey(b) : 0) ||
          positionOrder(
            { page: a.page, at: a.at ?? { x: -1, y: -1 } },
            { page: b.page, at: b.at ?? { x: -1, y: -1 } },
          ) ||
          a.number - b.number,
  );

export function ThreadPanel(props: PanelProps) {
  const { threads, selected, canComment, isPdf, page, versionId, viewer, caps } = props;
  const [tab, setTab] = useState<'open' | 'resolved'>('open');
  const [thisPage, setThisPage] = useState(false);
  const [mine, setMine] = useState(false);
  const [sort, setSort] = useState<Sort>('position');
  const open = threads.filter((x) => x.status === 'open');
  const resolved = threads.filter((x) => x.status === 'resolved');
  const list = useMemo(() => {
    const isMine = (type: string, id: string) => type === viewer.type && id === viewer.id;
    return sortThreads(
      (tab === 'open' ? open : resolved).filter(
        (x) =>
          (!thisPage || x.page === page) &&
          (!mine ||
            isMine(x.authorType, x.authorId) ||
            x.comments.some((c) => isMine(c.authorType, c.authorId))),
      ),
      sort,
    );
  }, [tab, open, resolved, thisPage, page, mine, viewer.type, viewer.id, sort]);

  /** Resolve or reopen; keep the keyboard on the list by moving to the neighbouring thread. */
  const toggle = async (th: Thread) => {
    const status = th.status === 'open' ? 'resolved' : 'open';
    const idx = list.findIndex((x) => x.id === th.id);
    const next = list[idx + 1] ?? list[idx - 1] ?? null;
    try {
      const updated = await api.patch<Thread>(`/threads/${th.id}`, { status });
      const review = useReview.getState();
      review.upsertThread(updated);
      review.say(
        status === 'resolved'
          ? t('Comment {n} resolved', { n: th.number })
          : t('Comment {n} reopened', { n: th.number }),
      );
      review.select(next?.id ?? null);
      focusSoon(next ? `#thread-${next.id} .thread-head` : `#tab-${tab}`);
    } catch (err) {
      toastError(err);
    }
  };

  // Follow the selection: switch tabs and scroll it into view.
  useEffect(() => {
    const th = threads.find((x) => x.id === selected);
    if (th && th.status !== tab) setTab(th.status);
    if (selected)
      document
        .getElementById(`thread-${selected}`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="thread-panel" aria-label={t('Comments')}>
      <div className="tabs" role="tablist" aria-label={t('Comment status')}>
        {(['open', 'resolved'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`tab-${k}`}
            aria-selected={tab === k}
            aria-controls="thread-tabpanel"
            tabIndex={tab === k ? 0 : -1}
            className={tab === k ? 'tab active' : 'tab'}
            onClick={() => setTab(k)}
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const to =
                e.key === 'Home'
                  ? 'open'
                  : e.key === 'End'
                    ? 'resolved'
                    : k === 'open'
                      ? 'resolved'
                      : 'open';
              setTab(to);
              focusSoon(`#tab-${to}`);
            }}
          >
            {k === 'open'
              ? t('Open ({n})', { n: open.length })
              : t('Resolved ({n})', { n: resolved.length })}
          </button>
        ))}
      </div>
      <div className="panel-filters row wrap small">
        {isPdf && (
          <label className="row">
            <input
              type="checkbox"
              checked={thisPage}
              onChange={(e) => setThisPage(e.target.checked)}
            />
            {t('This page')}
          </label>
        )}
        <label className="row">
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
          {t('Mine')}
        </label>
        <span className="grow" />
        <label className="row">
          <span className="sr-only">{t('Sort')}</span>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as Sort)}
            aria-label={t('Sort comments')}
          >
            <option value="position">{props.time ? t('By time') : t('By position')}</option>
            <option value="newest">{t('Newest first')}</option>
            <option value="oldest">{t('Oldest first')}</option>
          </select>
        </label>
      </div>
      <div
        id="thread-tabpanel"
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        className="thread-tabpanel"
        onKeyDown={(e) => {
          const el = e.target as HTMLElement;
          if (e.key !== 'r' || e.metaKey || e.ctrlKey || e.altKey) return;
          if (el.closest('input, textarea, select')) return;
          const th = threads.find((x) => x.id === selected);
          if (th && caps.canTriage) {
            e.preventDefault();
            void toggle(th);
          }
        }}
      >
        <ol id="thread-list" className="thread-list">
          {list.map((th) => (
            <ThreadItem
              key={th.id}
              {...props}
              thread={th}
              active={th.id === selected}
              onToggle={toggle}
            />
          ))}
        </ol>
        {list.length === 0 && (
          <p className="panel-empty muted">
            {tab === 'open'
              ? threads.length
                ? t('No open comments here. Nice work.')
                : canComment
                  ? t(
                      'No comments yet. Pick a tool and click the artwork, or write a general comment below.',
                    )
                  : t('No comments yet.')
              : t('Resolved comments show up here.')}
          </p>
        )}
        {tab === 'open' && open.length === 0 && resolved.length > 0 && props.onNewVersion && (
          <div className="panel-empty stack-tight">
            <p>{t('Every comment is resolved. Ready for the next version?')}</p>
            <button type="button" className="btn btn-sm" onClick={props.onNewVersion}>
              {t('Upload the next version')}
            </button>
          </div>
        )}
      </div>
      {canComment && <GeneralComposer versionId={versionId} time={props.time} />}
    </section>
  );
}

const ThreadItem = memo(function ThreadItem({
  thread: th,
  active,
  onSelect,
  viewer,
  nameFor,
  caps,
  isPdf,
  onToggle,
  time,
}: PanelProps & { thread: Thread; active: boolean; onToggle: (t: Thread) => Promise<void> }) {
  const when = time?.label(th) ?? null;
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const canReply = th.visibility === 'everyone' ? caps.canComment : caps.canCommentInternal;
  const patch = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const updated = await api.patch<Thread>(`/threads/${th.id}`, body);
      useReview.getState().upsertThread(updated);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const first = th.comments[0];
  return (
    <li
      id={`thread-${th.id}`}
      className={`thread${active ? ' active' : ''}${th.ghost ? ' ghost' : ''}${th.visibility === 'internal' ? ' internal' : ''}`}
    >
      <button
        type="button"
        className="thread-head"
        aria-expanded={active}
        onClick={() => onSelect(th)}
      >
        <span className={`pin-badge c-${th.color}`} aria-hidden="true">
          {th.number}
        </span>
        <span className="grow stack-tight">
          <span className="row wrap small">
            <strong>{nameFor(th.authorType, th.authorId)}</strong>
            {th.authorType === 'guest' && <span className="tag tag-guest">{t('Guest')}</span>}
            <span className="muted" title={fullTime(th.createdAt)}>
              {relativeTime(th.createdAt)}
            </span>
          </span>
          <span className="sr-only">{t('Comment {n}', { n: th.number })}</span>
          {!active && (
            <span className="clamp-3">{first?.deletedAt ? t('Comment deleted') : first?.body}</span>
          )}
        </span>
      </button>
      <div className="row wrap small thread-chips">
        {isPdf && th.at && <span className="tag">{t('Page {n}', { n: th.page + 1 })}</span>}
        {when && (
          <span
            className="tag tabular"
            title={th.frames ? t('Frame {n}', { n: th.frames.start }) : undefined}
          >
            <Clock size={12} strokeWidth={1.75} aria-hidden="true" />{' '}
            <span className="sr-only">{t('At')} </span>
            {when}
          </span>
        )}
        {!th.at && !when && (
          <span className="tag">
            <MessageSquare size={12} strokeWidth={1.75} aria-hidden="true" /> {t('General')}
          </span>
        )}
        {th.visibility === 'internal' && (
          <span className="tag tag-internal">
            <Lock size={12} strokeWidth={1.75} aria-hidden="true" /> {t('Internal')}
          </span>
        )}
        {th.carriedFromId && <span className="tag">{t('Carried from the previous version')}</span>}
        {th.comments.length > 1 && !active && (
          <span className="muted">
            {plural(th.comments.length - 1, '{n} reply', '{n} replies')}
          </span>
        )}
      </div>
      {th.positionChanged && (
        <div className="thread-warning small">
          <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="grow">
            {t('This version’s page changed shape, so this pin may be in the wrong place.')}
          </span>
          {caps.canTriage && th.at && (
            <button
              type="button"
              className="link-btn"
              disabled={busy}
              onClick={() => void patch({ at: th.at })}
            >
              {t('Position is right')}
            </button>
          )}
        </div>
      )}
      {active && (
        <div className="thread-body">
          <ol className="comments">
            {th.comments.map((c, i) => (
              <CommentView
                key={c.id}
                comment={c}
                first={i === 0}
                viewer={viewer}
                nameFor={nameFor}
                caps={caps}
                visibility={th.visibility}
              />
            ))}
          </ol>
          {th.status === 'resolved' && th.resolvedBy && (
            <p className="small muted row">
              <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />
              {t('Resolved by {name} {when}', {
                name: nameFor('user', th.resolvedBy),
                when: th.resolvedAt ? relativeTime(th.resolvedAt) : '',
              })}
            </p>
          )}
          {(canReply || caps.canTriage) && (
            <div className="row wrap thread-actions">
              {canReply && !replying && (
                <button type="button" className="btn btn-sm" onClick={() => setReplying(true)}>
                  <CornerDownRight size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Reply')}
                </button>
              )}
              {caps.canTriage && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void onToggle(th).finally(() => setBusy(false));
                  }}
                >
                  {th.status === 'open' ? (
                    <>
                      <CheckCircle2 size={14} strokeWidth={1.75} aria-hidden="true" />{' '}
                      {t('Resolve')}
                    </>
                  ) : (
                    <>
                      <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" /> {t('Reopen')}
                    </>
                  )}
                </button>
              )}
              {caps.canTriage && th.authorType === viewer.type && th.authorId === viewer.id && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() =>
                    void patch({
                      visibility: th.visibility === 'internal' ? 'everyone' : 'internal',
                    })
                  }
                >
                  {th.visibility === 'internal' ? t('Show to everyone') : t('Make internal')}
                </button>
              )}
            </div>
          )}
          {replying && (
            <ReplyBox
              threadId={th.id}
              internal={th.visibility === 'internal'}
              onDone={() => setReplying(false)}
            />
          )}
        </div>
      )}
    </li>
  );
});

function CommentView({
  comment: c,
  first,
  viewer,
  nameFor,
  caps,
  visibility,
}: {
  comment: Comment;
  first: boolean;
  viewer: Who;
  nameFor: PanelProps['nameFor'];
  caps: Caps;
  visibility: ThreadVisibility;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.body);
  const mine = c.authorType === viewer.type && c.authorId === viewer.id;
  const canWrite = visibility === 'everyone' ? caps.canComment : caps.canCommentInternal;
  const canEdit = mine && !c.deletedAt && canWrite;
  const canDelete = !c.deletedAt && ((mine && canWrite) || caps.orgAdmin);
  const author = nameFor(c.authorType, c.authorId);
  const save = async () => {
    try {
      const updated = await api.patch<Comment>(`/comments/${c.id}`, { body: text });
      useReview.getState().upsertComment(updated);
      setEditing(false);
    } catch (err) {
      toastError(err);
    }
  };
  const allPeople = Object.values(useReview((st) => st.people));
  const remove = async () => {
    try {
      await api.del(`/comments/${c.id}`);
      useReview.getState().upsertComment({ ...c, body: '', deletedAt: new Date().toISOString() });
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <li className={first ? 'comment first' : 'comment'}>
      {!first && (
        <div className="row small">
          <Avatar id={c.authorId} name={author} size={20} guest={c.authorType === 'guest'} />
          <strong>{author}</strong>
          {c.authorType === 'guest' && <span className="tag tag-guest">{t('Guest')}</span>}
          <span className="muted" title={fullTime(c.createdAt)}>
            {relativeTime(c.createdAt)}
          </span>
        </div>
      )}
      {c.deletedAt ? (
        <p className="muted deleted">{t('Comment deleted')}</p>
      ) : editing ? (
        <div className="stack-tight">
          <textarea
            aria-label={t('Edit comment')}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={10000}
            autoFocus
          />
          <div className="row">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!text.trim()}
              onClick={() => void save()}
            >
              {t('Save')}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      ) : (
        <RichText text={c.body} people={allPeople} />
      )}
      {!c.deletedAt && !editing && (
        <div className="row small muted">
          {c.editedAt && <span title={fullTime(c.editedAt)}>{t('edited')}</span>}
          {canEdit && (
            <button type="button" className="link-btn" onClick={() => setEditing(true)}>
              {t('Edit')}
            </button>
          )}
          {canDelete && (
            <button type="button" className="link-btn" onClick={() => void remove()}>
              {t('Delete')}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function ReplyBox({
  threadId,
  internal,
  onDone,
}: {
  threadId: string;
  internal: boolean;
  onDone: () => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const people = useMentionable();
  const send = async () => {
    try {
      const c = await api.post<Comment>(`/threads/${threadId}/comments`, {
        body: text,
        mentions: mentionsIn(text, people, { internal }),
      });
      useReview.getState().upsertComment(c);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form
      className="stack-tight"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void send();
      }}
    >
      <MentionTextarea
        aria-label={t('Reply')}
        people={people.filter((p) => !internal || p.type !== 'guest')}
        value={text}
        onValue={setText}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) void send();
          if (e.key === 'Escape') onDone();
        }}
        rows={2}
        maxLength={10000}
        autoFocus
        placeholder={t('Write a reply')}
      />
      {error && <div className="field-error">{error}</div>}
      <div className="row">
        <button type="submit" className="btn btn-sm btn-primary" disabled={!text.trim()}>
          {t('Reply')}
        </button>
        <button type="button" className="btn btn-sm" onClick={onDone}>
          {t('Cancel')}
        </button>
      </div>
    </form>
  );
}

function GeneralComposer({ versionId, time }: { versionId: string; time?: TimeContext }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [timed, setTimed] = useState(true);
  const ref = useRef<HTMLTextAreaElement>(null);
  const people = useMentionable();
  const anchor = time?.anchor();
  const send = async () => {
    setBusy(true);
    try {
      const at = time && timed ? time.anchor() : null;
      const th = await api.post<Thread>(`/versions/${versionId}/threads`, {
        body: text,
        mentions: mentionsIn(text, people),
        ...(at?.frames ? { frames: at.frames } : {}),
        ...(at?.ms ? { ms: at.ms } : {}),
      });
      useReview.getState().upsertThread(th);
      setText('');
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };
  const label = time ? t('Comment at this moment') : t('Comment on the whole proof');
  return (
    <form
      className="general-composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void send();
      }}
    >
      <label htmlFor="general-comment" className="sr-only">
        {timed && anchor ? t('Comment at {time}', { time: anchor.label }) : label}
      </label>
      <MentionTextarea
        id="general-comment"
        ref={ref}
        people={people}
        value={text}
        onValue={setText}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) void send();
        }}
        rows={2}
        maxLength={10000}
        placeholder={
          timed && anchor
            ? t('Comment at {time}', { time: anchor.label })
            : t('Comment on the whole proof')
        }
      />
      <div className="row small">
        {anchor && (
          <label className="row grow">
            <input type="checkbox" checked={timed} onChange={(e) => setTimed(e.target.checked)} />
            <span className="tabular">{t('At {time}', { time: anchor.label })}</span>
          </label>
        )}
        <button type="submit" className="btn btn-sm" disabled={busy || !text.trim()}>
          {t('Post')}
        </button>
      </div>
    </form>
  );
}

const COLOR_NAMES = [
  () => t('Red'),
  () => t('Orange'),
  () => t('Yellow'),
  () => t('Green'),
  () => t('Teal'),
  () => t('Blue'),
  () => t('Purple'),
  () => t('White'),
];

/** The composer that opens beside a new pin or shape. */
export function Composer({
  color,
  onColor,
  onPost,
  onCancel,
  allowInternal = true,
}: {
  color: number;
  onColor: (c: number) => void;
  /** Guests only post comments everyone can see. */
  allowInternal?: boolean;
  onPost: (
    body: string,
    visibility: ThreadVisibility,
    mentions: ReturnType<typeof mentionsIn>,
  ) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [visibility, setVisibility] = useState<ThreadVisibility>('everyone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = useMentionable();
  const internal = visibility === 'internal';
  const post = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onPost(text, visibility, mentionsIn(text, people, { internal }));
    } catch (err) {
      // Cancelled (the person closed the "who are you?" sheet): keep the draft, no error.
      if ((err as Error).name !== 'AbortError') setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <form
      className={`composer${visibility === 'internal' ? ' internal' : ''}`}
      aria-label={t('New comment')}
      onSubmit={(e) => {
        e.preventDefault();
        void post();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <MentionTextarea
        aria-label={t('Comment')}
        people={people.filter((p) => !internal || p.type !== 'guest')}
        value={text}
        onValue={setText}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void post();
        }}
        rows={3}
        maxLength={10000}
        autoFocus
        placeholder={t('What should change here?')}
      />
      <fieldset className="swatches">
        <legend className="sr-only">{t('Color')}</legend>
        {[1, 2, 3, 4, 5, 6, 7, 8].map((c) => (
          <label key={c} className={`swatch c-${c}`}>
            <input type="radio" name="color" checked={color === c} onChange={() => onColor(c)} />
            <span className="sr-only">{COLOR_NAMES[c - 1]!()}</span>
          </label>
        ))}
      </fieldset>
      {allowInternal && (
        <fieldset className="segmented" aria-label={t('Who can see this')}>
          <label className={visibility === 'everyone' ? 'on' : ''}>
            <input
              type="radio"
              name="vis"
              checked={visibility === 'everyone'}
              onChange={() => setVisibility('everyone')}
            />
            {t('Everyone')}
          </label>
          <label className={visibility === 'internal' ? 'on' : ''}>
            <input
              type="radio"
              name="vis"
              checked={visibility === 'internal'}
              onChange={() => setVisibility('internal')}
            />
            <Lock size={12} strokeWidth={1.75} aria-hidden="true" /> {t('Internal only')}
          </label>
        </fieldset>
      )}
      {error && <div className="field-error">{error}</div>}
      <div className="row">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !text.trim()}>
          {t('Post')}
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          {t('Cancel')}
        </button>
        <span className="grow" />
        <span className="small muted">{t('⌘/Ctrl + Enter')}</span>
      </div>
    </form>
  );
}
