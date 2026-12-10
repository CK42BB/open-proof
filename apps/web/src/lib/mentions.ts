// SPDX-License-Identifier: AGPL-3.0-only
// @mentions in comments (PRD A-3). The text keeps "@Name"; who was mentioned is worked out from
// the people on the proof when the comment is sent, so editing the text is all it takes to add
// or drop a mention. Guests can't see internal comments, so they're never mentioned in one.
import type { Person } from '@opensuite/proof-shared';

export interface MentionRef {
  type: Person['type'];
  id: string;
}

/** Longest names first, so "@Ana Lima" wins over "@Ana". */
const byLength = (people: Person[]) => [...people].sort((a, b) => b.name.length - a.name.length);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name matches only as a whole: "@Ana" doesn't match inside "@Anabel". */
const nameAt = (name: string) => new RegExp(`(^|[^\\w@])@${escape(name)}(?![\\p{L}\\p{N}_])`, 'u');

export function mentionsIn(
  text: string,
  people: Person[],
  opts: { internal?: boolean; self?: MentionRef | null } = {},
): MentionRef[] {
  const out: MentionRef[] = [];
  let rest = text;
  for (const p of byLength(people)) {
    if (!p.name.trim()) continue;
    if (opts.internal && p.type === 'guest') continue;
    if (opts.self && opts.self.type === p.type && opts.self.id === p.id) continue;
    const re = nameAt(p.name);
    if (re.test(rest)) {
      out.push({ type: p.type, id: p.id });
      // Blank out matches so a shorter name can't match inside a longer one.
      rest = rest.replace(new RegExp(re.source, 'gu'), (_m, pre: string) => `${pre} `);
    }
  }
  return out.slice(0, 20);
}

/** The "@query" being typed just before the caret, if any. */
export function mentionQuery(text: string, caret: number) {
  const before = text.slice(0, caret);
  const m = /(^|[\s([{])@([\p{L}\p{N}_.'’-]*(?: [\p{L}\p{N}_.'’-]*)?)$/u.exec(before);
  if (!m) return null;
  const query = m[2]!;
  if (query.length > 40) return null;
  return { start: caret - query.length - 1, query };
}

/** People whose name starts with (or has a word starting with) the query. */
export function suggest(people: Person[], query: string, limit = 6) {
  const q = query.trim().toLocaleLowerCase();
  return people
    .filter((p) => {
      const n = p.name.toLocaleLowerCase();
      return !q || n.startsWith(q) || n.split(/\s+/).some((w) => w.startsWith(q));
    })
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Split text into plain runs and mentions of known people, for display. */
export function splitMentions(text: string, people: Person[]) {
  const names = byLength(people)
    .map((p) => p.name)
    .filter((n) => n.trim());
  if (!names.length) return [{ text, mention: false }];
  const re = new RegExp(
    `(^|[^\\w@])(@(?:${names.map(escape).join('|')}))(?![\\p{L}\\p{N}_])`,
    'gu',
  );
  const parts: Array<{ text: string; mention: boolean }> = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index! + m[1]!.length;
    if (start > last) parts.push({ text: text.slice(last, start), mention: false });
    parts.push({ text: m[2]!, mention: true });
    last = start + m[2]!.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), mention: false });
  return parts;
}
