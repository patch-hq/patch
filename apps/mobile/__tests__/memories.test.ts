// Settings → Memories: how a page of the account's memories is named and grouped
// (src/lib/memories.ts). Searching and paging are the server's.

import { describe, it, expect } from 'vitest';
import { ACCOUNT_MEMORY_SCOPE, type MemorySummary } from '@patch/wire';
import {
  groupByScope,
  memoryMeta,
  memoryTitle,
  scopeLabel,
  MEMORY_TYPES,
} from '../src/lib/memories';

function mem(p: Partial<MemorySummary> & { id: string }): MemorySummary {
  return {
    scope: ACCOUNT_MEMORY_SCOPE,
    file: `${p.id}.md`,
    name: '',
    description: '',
    memoryType: 'user',
    updatedAt: 0,
    ...p,
  };
}

const nav = mem({
  id: 'a',
  name: 'Android nav bar',
  memoryType: 'feedback',
  scope: 'github.com/tom/portfolio',
});
const deploy = mem({
  id: 'b',
  name: 'Deploy order',
  memoryType: 'project',
  scope: 'github.com/tom/patch',
});
const phone = mem({ id: 'c', name: 'Tom’s phone' });

describe('memories', () => {
  it('offers the design’s type chips in order', () => {
    expect(MEMORY_TYPES).toEqual(['all', 'user', 'feedback', 'project', 'reference']);
  });

  it('labels a project by its last path part, and the account’s own as About you', () => {
    expect(scopeLabel('github.com/tom/portfolio')).toBe('portfolio');
    expect(scopeLabel('portfolio')).toBe('portfolio');
    expect(scopeLabel(ACCOUNT_MEMORY_SCOPE)).toBe('About you');
  });

  it('titles an entry by its name, else its file', () => {
    expect(memoryTitle(nav)).toBe('Android nav bar');
    expect(memoryTitle(mem({ id: 'x' }))).toBe('x.md');
  });

  it('groups a page by project in the order the server sent it', () => {
    const groups = groupByScope([
      deploy,
      phone,
      nav,
      mem({ id: 'd', name: 'Other', scope: deploy.scope }),
    ]);
    expect(groups.map((g) => [g.label, g.entries.map(memoryTitle)])).toEqual([
      ['patch', ['Deploy order', 'Other']],
      ['About you', ['Tom’s phone']],
      ['portfolio', ['Android nav bar']],
    ]);
  });

  it('describes an entry as type · project · date, with the year only when it is not this one', () => {
    const now = new Date(2026, 8, 27).getTime();
    expect(memoryMeta({ ...nav, updatedAt: new Date(2026, 8, 13).getTime() }, now)).toBe(
      'feedback · portfolio · 13 Sep',
    );
    expect(memoryMeta({ ...nav, updatedAt: new Date(2025, 0, 2).getTime() }, now)).toBe(
      'feedback · portfolio · 2 Jan 2025',
    );
    expect(
      memoryMeta({ ...phone, memoryType: '', updatedAt: new Date(2026, 8, 1).getTime() }, now),
    ).toBe('unknown · About you · 1 Sep');
  });
});
