// SPDX-License-Identifier: AGPL-3.0-only
// Compare → Text changes for PDFs (PRD X-4). The text layers the server extracted for each
// page are compared word by word (lib/textDiff), page N against page N. Removed words are
// marked on the older version (struck through), added words on the newer one (underlined), and
// the list of changes is the keyboard and screen-reader way through them.
import { useEffect, useState } from 'react';
import type { Version, Viewport } from '@opensuite/proof-shared';
import { plural, t } from '../lib/i18n';
import {
  describeHunk,
  diffWords,
  MAX_WORDS,
  unionBox,
  wordsFromLayer,
  type Box,
  type TextLayerJson,
  type Word,
  type WordDiff,
} from '../lib/textDiff';
import { Alert, Spinner } from '../components/ui';

/** Pages compared at most; past this the list says so. */
export const MAX_TEXT_PAGES = 100;
/** Word marks drawn per side and page at most (the list still has every change). */
const MAX_MARKS = 2000;

export interface PageText {
  /** 0-based page index. */
  page: number;
  /** Words on the page in the older / newer version; null when that version has no such page. */
  older: Word[] | null;
  newer: Word[] | null;
  diff: WordDiff | null;
}

export interface TextChanges {
  status: 'idle' | 'loading' | 'ready' | 'error';
  pages: PageText[];
  /** Pages in the longer version (compared or not). */
  totalPages: number;
  /** Neither version has any extracted text. */
  noText: boolean;
}

const IDLE: TextChanges = { status: 'idle', pages: [], totalPages: 0, noText: false };

async function fetchLayer(url: string | null | undefined): Promise<Word[] | 'none'> {
  if (!url) return 'none';
  const r = await fetch(url, { credentials: 'same-origin' });
  if (r.status === 404) return 'none';
  if (!r.ok) throw new Error(String(r.status));
  return wordsFromLayer((await r.json()) as TextLayerJson);
}

/** Load and compare the text of every page (up to MAX_TEXT_PAGES), a few pages at a time. */
export function useTextChanges({
  enabled,
  older,
  newer,
  attempt,
}: {
  enabled: boolean;
  older: Version | null;
  newer: Version | null;
  attempt: number;
}): TextChanges {
  const [state, setState] = useState<TextChanges>(IDLE);
  const key = enabled && older && newer ? `${older.id}:${newer.id}` : '';
  useEffect(() => {
    if (!key || !older || !newer) {
      setState(IDLE);
      return;
    }
    let cancelled = false;
    const totalPages = Math.max(older.pages.length, newer.pages.length);
    const count = Math.min(totalPages, MAX_TEXT_PAGES);
    setState({ ...IDLE, status: 'loading', totalPages });
    void (async () => {
      const pages: PageText[] = [];
      let anyText = false;
      try {
        for (let start = 0; start < count; start += 4) {
          const batch = await Promise.all(
            Array.from({ length: Math.min(4, count - start) }, async (_, k) => {
              const i = start + k;
              const [o, n] = await Promise.all([
                i < older.pages.length ? fetchLayer(older.pages[i]!.text) : null,
                i < newer.pages.length ? fetchLayer(newer.pages[i]!.text) : null,
              ]);
              if ((o && o !== 'none') || (n && n !== 'none')) anyText = true;
              const ow = o === 'none' ? [] : o;
              const nw = n === 'none' ? [] : n;
              return { page: i, older: ow, newer: nw, diff: null } as PageText;
            }),
          );
          if (cancelled) return;
          // Diff page by page, yielding in between so the page stays responsive.
          for (const p of batch) {
            if (p.older && p.newer)
              p.diff = diffWords(
                p.older.map((w) => w.text),
                p.newer.map((w) => w.text),
              );
            pages.push(p);
            await new Promise((r) => setTimeout(r, 0));
            if (cancelled) return;
          }
        }
        setState({ status: 'ready', pages, totalPages, noText: !anyText });
      } catch {
        if (!cancelled) setState({ ...IDLE, status: 'error', totalPages });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

/** One entry in the list of changes. */
export interface Change {
  key: string;
  page: number;
  kind: 'changed' | 'removed' | 'added' | 'page-added' | 'page-removed' | 'too-many';
  before: string;
  after: string;
  /** Where to look: a box on the older or newer version's page. */
  focus: { side: 'older' | 'newer'; box: Box } | null;
  /** Index of the hunk on its page, to mark the selected one. */
  hunk: number;
}

const note = (page: number, kind: Change['kind']): Change => ({
  key: `${page}:${kind}`,
  page,
  kind,
  before: '',
  after: '',
  focus: null,
  hunk: -1,
});

export function changesOf(tc: TextChanges): Change[] {
  const out: Change[] = [];
  for (const p of tc.pages) {
    if (!p.older) {
      out.push(note(p.page, 'page-added'));
      continue;
    }
    if (!p.newer) {
      out.push(note(p.page, 'page-removed'));
      continue;
    }
    if (!p.diff) continue;
    if (p.diff.tooMany) {
      out.push(note(p.page, 'too-many'));
      continue;
    }
    const ow = p.older.map((w) => w.text);
    const nw = p.newer.map((w) => w.text);
    p.diff.hunks.forEach((h, i) => {
      const d = describeHunk(ow, nw, h);
      const nb = unionBox(p.newer!, h.bStart, h.bEnd);
      const ob = unionBox(p.older!, h.aStart, h.aEnd);
      out.push({
        key: `${p.page}:${i}`,
        page: p.page,
        kind: d.kind,
        before: d.before,
        after: d.after,
        focus: nb ? { side: 'newer', box: nb } : ob ? { side: 'older', box: ob } : null,
        hunk: i,
      });
    });
  }
  return out;
}

/** The accessible name of a change, as a full sentence. */
export function changeLabel(c: Change, newer: number) {
  const p = c.page + 1;
  switch (c.kind) {
    case 'changed':
      return t('Page {p}: “{before}” changed to “{after}”', {
        p,
        before: c.before,
        after: c.after,
      });
    case 'removed':
      return t('Page {p}: removed “{before}”', { p, before: c.before });
    case 'added':
      return t('Page {p}: added “{after}”', { p, after: c.after });
    case 'page-added':
      return t('Page {p} is new in version {n}', { p, n: newer });
    case 'page-removed':
      return t('Page {p} is not in version {n}', { p, n: newer });
    case 'too-many':
      return t('Page {p} changed too much to list word by word', { p });
  }
}

/** Marks over one side's changed words, positioned from the viewport. Decorative: the list is
 * the accessible equivalent. */
export function TextMarks({
  page,
  side,
  vp,
  selected,
}: {
  page: PageText | undefined;
  side: 'older' | 'newer';
  vp: Viewport | null;
  selected: number | null;
}) {
  if (!page?.diff || !vp || !page.older || !page.newer) return null;
  const words = side === 'older' ? page.older : page.newer;
  const marks: React.ReactNode[] = [];
  page.diff.hunks.forEach((h, i) => {
    const [s, e] = side === 'older' ? [h.aStart, h.aEnd] : [h.bStart, h.bEnd];
    for (let k = s; k < e && marks.length < MAX_MARKS; k++) {
      const b = words[k]?.box;
      if (!b) continue;
      marks.push(
        <span
          key={k}
          className={`text-mark ${side === 'older' ? 'removed' : 'added'}${i === selected ? ' on' : ''}`}
          style={{
            left: vp.panX + b.x * vp.zoom,
            top: vp.panY + b.y * vp.zoom,
            width: b.w * vp.zoom,
            height: b.h * vp.zoom,
          }}
        />,
      );
    }
  });
  return (
    <div className="text-marks" aria-hidden="true">
      {marks}
    </div>
  );
}

export function TextPanel({
  tc,
  older,
  newer,
  selected,
  onSelect,
  onRetry,
}: {
  tc: TextChanges;
  older: Version;
  newer: Version;
  selected: string | null;
  onSelect: (c: Change) => void;
  onRetry: () => void;
}) {
  const changes = tc.status === 'ready' ? changesOf(tc) : [];
  const changedPages = new Set(changes.map((c) => c.page)).size;
  const truncatedPages = tc.pages.filter((p) => p.diff?.truncated).map((p) => p.page + 1);
  const summary =
    tc.status !== 'ready'
      ? ''
      : tc.noText
        ? t('These versions have no text to compare. Try Difference to compare the pixels.')
        : changes.length === 0
          ? t('No text changes.')
          : changedPages === 1
            ? plural(changes.length, '1 text change on 1 page.', '{n} text changes on 1 page.')
            : plural(
                changes.length,
                '1 text change on {pages} pages.',
                '{n} text changes on {pages} pages.',
                { pages: changedPages },
              );
  return (
    <aside className="compare-list" aria-labelledby="text-heading">
      <h2 id="text-heading" className="compare-list-title">
        {t('Text changes')}
      </h2>
      <p className="small muted">
        {t('Words that changed from version {a} to version {b}, page by page.', {
          a: older.number,
          b: newer.number,
        })}
      </p>
      <ul className="diff-legend small">
        <li>
          <del className="text-sample removed">{t('Struck through')}</del>{' '}
          {t('removed from version {n}', { n: older.number })}
        </li>
        <li>
          <ins className="text-sample added">{t('Underlined')}</ins>{' '}
          {t('added in version {n}', { n: newer.number })}
        </li>
      </ul>
      {tc.status === 'loading' && <Spinner label={t('Comparing the text…')} />}
      <p role="status" className="compare-summary">
        {summary}
      </p>
      {tc.status === 'error' && (
        <Alert kind="error">
          {t('The text of these versions could not be loaded.')}{' '}
          <button type="button" className="link-btn" onClick={onRetry}>
            {t('Try again')}
          </button>
        </Alert>
      )}
      {tc.status === 'ready' && tc.totalPages > MAX_TEXT_PAGES && (
        <p className="compare-list-note small">
          {t('Only the first {n} of {total} pages were compared.', {
            n: MAX_TEXT_PAGES,
            total: tc.totalPages,
          })}
        </p>
      )}
      {truncatedPages.length > 0 && (
        <p className="compare-list-note small">
          {truncatedPages.length === 1
            ? t('Page {p} is very long, so only its first {n} words were compared.', {
                p: truncatedPages[0]!,
                n: MAX_WORDS.toLocaleString(),
              })
            : t('Pages {pages} are very long, so only their first {n} words were compared.', {
                pages: truncatedPages.join(', '),
                n: MAX_WORDS.toLocaleString(),
              })}
        </p>
      )}
      {changes.length > 0 && (
        <ol className="change-list" aria-label={t('Text changes')}>
          {changes.map((c) => (
            <li key={c.key}>
              <button
                type="button"
                className="change-item"
                aria-current={selected === c.key ? 'true' : undefined}
                aria-label={changeLabel(c, newer.number)}
                onClick={() => onSelect(c)}
              >
                {c.kind === 'changed' || c.kind === 'removed' || c.kind === 'added' ? (
                  <>
                    <span className="change-page">{t('Page {p}:', { p: c.page + 1 })}</span>{' '}
                    {c.before && <del className="text-sample removed">{c.before}</del>}
                    {c.kind === 'changed' && <span aria-hidden="true"> → </span>}
                    {c.after && <ins className="text-sample added">{c.after}</ins>}
                  </>
                ) : (
                  changeLabel(c, newer.number)
                )}
              </button>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
