// SPDX-License-Identifier: AGPL-3.0-only
// A comment textarea that suggests people after "@" (PRD A-3). A combobox: the textarea keeps
// focus, arrow keys move through the list, Enter or Tab picks, Escape closes it. Picking puts
// "@Name " in the text; mentionsIn() works out who's mentioned when the comment is sent.
import {
  forwardRef,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type TextareaHTMLAttributes,
} from 'react';
import type { Person } from '@opensuite/proof-shared';
import { mentionQuery, suggest } from '../lib/mentions';
import { plural, t } from '../lib/i18n';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string;
  onValue: (v: string) => void;
  people: Person[];
};

export const MentionTextarea = forwardRef<HTMLTextAreaElement, Props>(function MentionTextarea(
  { value, onValue, people, onKeyDown, ...rest },
  outer,
) {
  const inner = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  const [q, setQ] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const options = q ? suggest(people, q.query) : [];
  const open = !!q && options.length > 0;

  const update = (text: string, caret: number) => {
    const next = mentionQuery(text, caret);
    setQ(next);
    if (next?.query !== q?.query) setActive(0);
  };

  const pick = (p: Person) => {
    if (!q) return;
    const el = inner.current;
    const caret = el?.selectionStart ?? value.length;
    const next = `${value.slice(0, q.start)}@${p.name} ${value.slice(caret)}`;
    const at = q.start + p.name.length + 2;
    onValue(next);
    setQ(null);
    requestAnimationFrame(() => el?.setSelectionRange(at, at));
  };

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setActive((a) => (a + d + options.length) % options.length);
        return;
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
        e.preventDefault();
        pick(options[active]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setQ(null);
        return;
      }
    }
    onKeyDown?.(e);
  };

  return (
    <div className="mention-field">
      <textarea
        {...rest}
        ref={(el) => {
          inner.current = el;
          if (typeof outer === 'function') outer(el);
          else if (outer) outer.current = el;
        }}
        value={value}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onChange={(e) => {
          onValue(e.target.value);
          update(e.target.value, e.target.selectionStart);
        }}
        onSelect={(e) => update(value, e.currentTarget.selectionStart)}
        onBlur={() => setQ(null)}
        onKeyDown={keys}
      />
      <span className="sr-only" role="status" aria-live="polite">
        {open
          ? plural(
              options.length,
              '{n} person suggested. Use the up and down arrows, then Enter.',
              '{n} people suggested. Use the up and down arrows, then Enter.',
            )
          : ''}
      </span>
      {open && (
        <ul id={listId} role="listbox" className="mention-list" aria-label={t('People')}>
          {options.map((p, i) => (
            <li
              key={`${p.type}:${p.id}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : undefined}
              // Keep focus in the textarea while picking with the mouse.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(p);
              }}
            >
              {p.name}
              {p.type === 'guest' && <span className="tag">{t('Guest')}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
