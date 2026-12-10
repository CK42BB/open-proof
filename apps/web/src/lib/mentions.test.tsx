// SPDX-License-Identifier: AGPL-3.0-only
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Person } from '@opensuite/proof-shared';
import { RichText } from '../components/RichText';
import { mentionQuery, mentionsIn, splitMentions, suggest } from './mentions';

const people: Person[] = [
  { type: 'user', id: 'u1', name: 'Ana', email: null },
  { type: 'user', id: 'u2', name: 'Ana Lima', email: null },
  { type: 'guest', id: 'g1', name: 'Rosa Alvarez', email: null },
];

describe('mentions', () => {
  it('finds whole names, longest first', () => {
    expect(mentionsIn('Thanks @Ana Lima!', people)).toEqual([{ type: 'user', id: 'u2' }]);
    expect(mentionsIn('@Ana and @Ana Lima', people)).toEqual([
      { type: 'user', id: 'u2' },
      { type: 'user', id: 'u1' },
    ]);
    expect(mentionsIn('@Anabel', people)).toEqual([]);
    expect(mentionsIn('mail ana@Ana', people)).toEqual([]);
  });

  it('never mentions a guest in an internal comment, or yourself', () => {
    expect(mentionsIn('@Rosa Alvarez please', people, { internal: true })).toEqual([]);
    expect(mentionsIn('@Ana', people, { self: { type: 'user', id: 'u1' } })).toEqual([]);
  });

  it('reads the query being typed and suggests matching names', () => {
    expect(mentionQuery('Hi @Ro', 6)).toEqual({ start: 3, query: 'Ro' });
    expect(mentionQuery('mail a@b', 8)).toBeNull();
    expect(suggest(people, 'li').map((p) => p.name)).toEqual(['Ana Lima']);
    expect(suggest(people, '').length).toBe(3);
  });

  it('splits text into mentions for display', () => {
    expect(splitMentions('ok @Rosa Alvarez.', people)).toEqual([
      { text: 'ok ', mention: false },
      { text: '@Rosa Alvarez', mention: true },
      { text: '.', mention: false },
    ]);
  });
});

describe('RichText', () => {
  it('formats bold, italic, code, lists and links', () => {
    const { container } = render(
      <RichText
        text={'**Bold** and *it* and `x`\n\n- one\n- two\n\nSee https://example.com/a.'}
        people={people}
      />,
    );
    expect(container.querySelector('strong')?.textContent).toBe('Bold');
    expect(container.querySelector('em')?.textContent).toBe('it');
    expect(container.querySelector('code')?.textContent).toBe('x');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    const a = container.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.com/a');
    expect(a.getAttribute('rel')).toContain('noopener');
  });

  it('never turns text into markup or unsafe links', () => {
    const { container } = render(
      <RichText text={'<img src=x onerror=alert(1)> [x](javascript:alert(1)) <b>hi</b>'} />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
