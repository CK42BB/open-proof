// SPDX-License-Identifier: AGPL-3.0-only
// Comment text with light formatting (PRD A-3): **bold**, *italic*, `code`, links, bullet
// lists, line breaks and @mentions. It builds React elements from the text and never sets
// HTML, so nothing anyone types can become markup or script. Links open only http(s) URLs.
import { Fragment, type ReactNode } from 'react';
import type { Person } from '@opensuite/proof-shared';
import { splitMentions } from '../lib/mentions';

const SAFE_URL = /^https?:\/\/[^\s<>"]+$/i;

/** Inline markup, in priority order. Each pattern's first group is the inner text. */
const INLINE =
  /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^*\n]+)\*(?![\w*])|(?<![\w_])_([^_\n]+)_(?![\w_])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]'’])/giu;

function linkProps(href: string) {
  return { href, target: '_blank', rel: 'noopener noreferrer nofollow ugc' } as const;
}

function inline(text: string, people: Person[], key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  const plain = (s: string) => {
    for (const part of splitMentions(s, people))
      out.push(
        part.mention ? (
          <span key={`${key}m${n++}`} className="mention">
            {part.text}
          </span>
        ) : (
          <Fragment key={`${key}t${n++}`}>{part.text}</Fragment>
        ),
      );
  };
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) plain(text.slice(last, m.index));
    const k = `${key}i${n++}`;
    const [, code, bold, star, under, label, href, url] = m;
    if (code !== undefined) out.push(<code key={k}>{code}</code>);
    else if (bold !== undefined) out.push(<strong key={k}>{inline(bold, people, k)}</strong>);
    else if (star !== undefined || under !== undefined)
      out.push(<em key={k}>{inline((star ?? under)!, people, k)}</em>);
    else if (label !== undefined && href && SAFE_URL.test(href))
      out.push(
        <a key={k} {...linkProps(href)}>
          {label}
        </a>,
      );
    else if (url && SAFE_URL.test(url))
      out.push(
        <a key={k} {...linkProps(url)}>
          {url}
        </a>,
      );
    else plain(m[0]);
    last = m.index! + m[0].length;
  }
  if (last < text.length) plain(text.slice(last));
  return out;
}

const BULLET = /^\s*[-*•]\s+/;

export function RichText({
  text,
  people = [],
  className = 'comment-body',
}: {
  text: string;
  people?: Person[];
  className?: string;
}) {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  return (
    <div className={`${className} rich-text`}>
      {blocks.map((block, b) => {
        const lines = block.split('\n');
        if (lines.length && lines.every((l) => BULLET.test(l)))
          return (
            <ul key={b}>
              {lines.map((l, i) => (
                <li key={i}>{inline(l.replace(BULLET, ''), people, `${b}.${i}`)}</li>
              ))}
            </ul>
          );
        return (
          <p key={b}>
            {lines.map((l, i) => (
              <Fragment key={i}>
                {i > 0 && <br />}
                {inline(l, people, `${b}.${i}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
