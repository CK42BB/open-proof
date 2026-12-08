// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { Project, SearchHit } from '@opensuite/proof-shared';
import { hitHref, markSegments, matchProjects } from './search';
import { parseHoursList, parseWhole, stageSummary, templatesForProject } from './templates';
import { colorName, sortLabels } from './labels';

const hit = (h: Partial<SearchHit>): SearchHit => ({
  kind: 'proof',
  projectId: 'pr',
  projectName: 'Spring',
  proofId: 'p1',
  proofName: 'Banner',
  threadId: null,
  threadNumber: null,
  page: null,
  versionNumber: null,
  snippet: '',
  marks: [],
  ...h,
});

describe('markSegments', () => {
  it('splits a snippet into plain and marked parts', () => {
    expect(markSegments('make the logo bigger', [[9, 13]])).toEqual([
      { text: 'make the ', mark: false },
      { text: 'logo', mark: true },
      { text: ' bigger', mark: false },
    ]);
  });
  it('handles marks at the edges, out of order, overlapping and out of range', () => {
    expect(
      markSegments('logo blue', [
        [5, 9],
        [0, 4],
        [2, 3],
        [7, 50],
      ]),
    ).toEqual([
      { text: 'logo', mark: true },
      { text: ' ', mark: false },
      { text: 'blue', mark: true },
    ]);
  });
  it('returns the whole text when nothing is marked', () => {
    expect(markSegments('plain', [])).toEqual([{ text: 'plain', mark: false }]);
    expect(markSegments('', [[0, 2]])).toEqual([]);
  });
});

describe('hitHref', () => {
  it('opens a proof', () => {
    expect(hitHref(hit({}))).toBe('/proofs/p1');
  });
  it('opens a comment on its version with the thread selected', () => {
    expect(hitHref(hit({ kind: 'comment', threadId: 't9', versionNumber: 2 }))).toBe(
      '/proofs/p1?v=2&thread=t9',
    );
  });
  it('opens PDF text on its page (1-based in the viewer)', () => {
    expect(hitHref(hit({ kind: 'page', page: 0, versionNumber: 3 }))).toBe('/proofs/p1?v=3&page=1');
  });
});

describe('matchProjects', () => {
  const p = (name: string, status: Project['status'] = 'active') =>
    ({ id: name, name, status }) as Project;
  const list = [p('Autumn catalogue'), p('Café menu'), p('Spring banner', 'archived'), p('Banner')];
  it('matches every word, ignoring case and accents, prefix matches first', () => {
    expect(matchProjects(list, 'cafe').map((x) => x.name)).toEqual(['Café menu']);
    expect(matchProjects(list, 'BANNER').map((x) => x.name)).toEqual(['Banner', 'Spring banner']);
    expect(matchProjects(list, 'spring ban').map((x) => x.name)).toEqual(['Spring banner']);
  });
  it('returns nothing for an empty query', () => {
    expect(matchProjects(list, '  ')).toEqual([]);
  });
});

describe('templates and labels', () => {
  it('summarizes stages in order', () => {
    expect(stageSummary([{ name: 'Internal' }, { name: ' Client ' }])).toBe('Internal → Client');
    expect(stageSummary([])).toBe('No stages');
  });
  it('lists org templates, then the project’s own, never other projects’', () => {
    const tpl = (id: string, scope: 'org' | 'project', projectId: string | null, name = id) =>
      ({ id, scope, projectId, name }) as never;
    const out = templatesForProject(
      [tpl('b', 'project', 'p1'), tpl('x', 'project', 'p2'), tpl('a', 'org', null)],
      'p1',
    );
    expect(out.map((x: { id: string }) => x.id)).toEqual(['a', 'b']);
  });
  it('names label colors and sorts labels by name', () => {
    expect(colorName(6)).toBe('Blue');
    expect(colorName(99)).toBe('Red');
    expect(
      sortLabels([
        { id: '1', name: 'urgent', color: 1 },
        { id: '2', name: 'Approved copy', color: 4 },
      ]).map((l) => l.name),
    ).toEqual(['Approved copy', 'urgent']);
  });
});

describe('reminder and retention inputs', () => {
  it('parses a list of hours, largest first, without repeats or zeros', () => {
    expect(parseHoursList('4, 24 24')).toEqual([24, 4]);
    expect(parseHoursList('')).toEqual([]);
    expect(parseHoursList('0')).toEqual([]);
    expect(parseHoursList('2.5')).toBeNull();
    expect(parseHoursList('-1')).toBeNull();
    expect(parseHoursList('9000')).toBeNull();
  });
  it('accepts whole numbers in range only', () => {
    expect(parseWhole(' 30 ', 0, 100)).toBe(30);
    expect(parseWhole('0', 1, 100)).toBeNull();
    expect(parseWhole('101', 0, 100)).toBeNull();
    expect(parseWhole('ten', 0, 100)).toBeNull();
    expect(parseWhole('', 0, 100)).toBeNull();
  });
});
