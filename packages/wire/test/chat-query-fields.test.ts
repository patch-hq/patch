import { describe, expect, it } from 'vitest';
import {
  DATE_QUICK_PICKS,
  FILTER_FIELDS,
  SEARCH_DEFAULT_SORT,
  SEARCH_SORTS,
  SECTION_VIEWS,
  SORT_FIELDS,
  VIEW_KINDS,
  activeFilters,
  automationOfTicks,
  automationTicks,
  groupKey,
  groupLabel,
  sortLabel,
  sortOfView,
  viewQuery,
  withFilter,
  withoutFilter,
  type ChatQuery,
} from '../src/index.js';

const base: ChatQuery = { section: 'archived' };
const NOW = new Date(2026, 11, 9, 15, 0).getTime();

describe('section views', () => {
  it('only offers filters and sorts the table defines, and the default sort is offered', () => {
    for (const kind of VIEW_KINDS) {
      const v = SECTION_VIEWS[kind];
      for (const f of v.filters) expect(FILTER_FIELDS[f]).toBeDefined();
      for (const s of v.sorts) expect(SORT_FIELDS[s]).toBeDefined();
      expect(v.sorts).toContain(v.defaultSort.by);
    }
  });
});

describe('search sorts', () => {
  it('open on relevance, which has no direction to name', () => {
    expect(SEARCH_SORTS[0]).toBe(SEARCH_DEFAULT_SORT.by);
    expect(sortLabel(SEARCH_DEFAULT_SORT)).toBe('Relevance');
    expect(sortLabel({ by: 'name', dir: 'asc' })).toBe('Name, a to z');
  });
});

describe('viewQuery / sortOfView', () => {
  it('writes the default order out, and leaves a chosen order or a text search to the server', () => {
    expect(viewQuery('archived', base).sort).toEqual({ by: 'archivedAt', dir: 'desc' });
    const chosen: ChatQuery = { ...base, sort: { by: 'name', dir: 'asc' } };
    expect(viewQuery('archived', chosen)).toBe(chosen);
    const searched: ChatQuery = { ...base, text: 'sync' };
    expect(viewQuery('archived', searched)).toBe(searched);
    expect(sortOfView('archived', searched).by).toBe('relevance');
    expect(sortOfView('archived', base).by).toBe('archivedAt');
  });
});

describe('withFilter / withoutFilter', () => {
  it('adds, replaces and removes one filter, leaving the rest', () => {
    const a = withFilter(base, 'folders', ['/p']);
    const b = withFilter(a, 'pinned', true);
    expect(b.filters).toEqual({ folders: ['/p'], pinned: true });
    expect(withFilter(b, 'folders', ['/q']).filters?.folders).toEqual(['/q']);
    expect(withoutFilter(b, 'folders').filters).toEqual({ pinned: true });
  });
  it('drops the filters object when the last one goes, and does not mutate', () => {
    const a = withFilter(base, 'pinned', true);
    expect(withoutFilter(a, 'pinned')).toEqual(base);
    expect(a.filters).toEqual({ pinned: true });
  });
});

describe('activeFilters', () => {
  it('describes each filter in table order', () => {
    const q: ChatQuery = {
      section: 'archived',
      filters: {
        messages: { min: 5 },
        archivedAt: { from: new Date(2026, 10, 1).getTime(), to: new Date(2026, 11, 9).getTime() },
        folders: ['/a/patch'],
      },
    };
    expect(activeFilters(q, NOW, (_k, id) => id.split('/').pop()!)).toEqual([
      { key: 'folders', label: 'Project', value: 'patch' },
      { key: 'messages', label: 'Messages', value: '5+' },
      { key: 'archivedAt', label: 'Archived', value: '1 Nov – 9 Dec' },
    ]);
  });

  it('leaves a host that is not named out of its chip', () => {
    const q: ChatQuery = { section: 'all', filters: { hostIds: ['h1', 'h2'] } };
    expect(activeFilters(q, NOW, (_k, id) => (id === 'h1' ? 'Mac' : null))).toEqual([
      { key: 'hostIds', label: 'Host', value: 'Mac' },
    ]);
  });
});

describe('automation filter', () => {
  it('ticks any, none, or each job named', () => {
    expect(automationTicks(undefined)).toEqual([]);
    expect(automationTicks('any')).toEqual(['any']);
    expect(automationTicks({ jobIds: ['j1', 'j2'] })).toEqual(['j1', 'j2']);
  });
  it('lets the latest tick decide between any, none and jobs, and combines jobs', () => {
    expect(automationOfTicks([])).toBeUndefined();
    expect(automationOfTicks(['none'])).toBe('none');
    expect(automationOfTicks(['any', 'j1'])).toEqual({ jobIds: ['j1'] });
    expect(automationOfTicks(['j1', 'j2'])).toEqual({ jobIds: ['j1', 'j2'] });
    expect(automationOfTicks(['j1', 'j2', 'any'])).toBe('any');
  });
  it('names the jobs on its chip', () => {
    const names: Record<string, string> = { j1: 'Morning bus', j2: 'Parcels' };
    const chip = (automation: NonNullable<ChatQuery['filters']>['automation']) =>
      activeFilters(
        { section: 'hidden', filters: { automation } },
        NOW,
        (_k, id) => names[id] ?? id,
      )[0]?.value;
    expect(chip({ jobIds: ['j1', 'j2'] })).toBe('Morning bus, Parcels');
    expect(
      activeFilters({ section: 'hidden', filters: { automation: 'any' } }, NOW)[0]?.value,
    ).toBe('From a job');
  });
});

describe('date quick picks', () => {
  it('Today starts at local midnight and Last 7 days takes six days before it', () => {
    const today = DATE_QUICK_PICKS.find((p) => p.id === 'today')!.range(NOW);
    expect(today.from).toBe(new Date(2026, 11, 9).getTime());
    const week = DATE_QUICK_PICKS.find((p) => p.id === '7d')!.range(NOW);
    expect(week.from).toBe(new Date(2026, 11, 3).getTime());
  });
});

describe('groupKey', () => {
  const row = {
    lastUpdated: new Date(2026, 10, 21).getTime(),
    archivedAt: new Date(2026, 11, 4).getTime(),
    name: 'Fix sync',
    folder: '/home/p/patch',
  };
  it('groups time keys by month, naming the year only when it is not this one', () => {
    expect(groupKey(row, 'archivedAt')).toBe('2026-12');
    expect(groupKey(row, 'updated')).toBe('2026-11');
    expect(groupLabel('2026-12', 'archivedAt', NOW)).toBe('December');
    expect(groupLabel('2025-12', 'archivedAt', NOW)).toBe('December 2025');
  });
  it('groups names by first letter, the rest under #, and a missing value apart', () => {
    expect(groupKey(row, 'name')).toBe('F');
    expect(groupKey({ ...row, name: '9 lives' }, 'name')).toBe('#');
    expect(groupKey({ ...row, name: null }, 'name')).toBeNull();
    expect(groupKey({ ...row, archivedAt: undefined }, 'archivedAt')).toBeNull();
  });
  it('heads a missing value by what it means for the sort, never "No value"', () => {
    expect(groupLabel(null, 'archivedAt', NOW)).toBe('Earlier');
    expect(groupLabel(null, 'created', NOW)).toBe('Earlier');
    expect(groupLabel(null, 'name', NOW)).toBe('Unnamed');
    expect(groupLabel(null, 'snoozedUntil', NOW)).toBe('Unknown');
  });
  it('groups a snooze by when it wakes', () => {
    const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime();
    const key = (snoozedUntil: number | null): string | null =>
      groupKey({ ...row, snoozedUntil }, 'snoozedUntil', NOW);
    expect(key(at(9, 18))).toBe('Today');
    expect(key(at(10, 9))).toBe('Tomorrow');
    expect(key(at(22, 9))).toBe('Later');
    expect(key(null)).toBeNull();
  });
  it('groups projects by folder and has no groups for message counts', () => {
    expect(groupKey(row, 'project')).toBe('/home/p/patch');
    expect(groupLabel('/home/p/patch', 'project', NOW)).toBe('patch');
    expect(groupKey(row, 'messages')).toBe('');
  });
});
