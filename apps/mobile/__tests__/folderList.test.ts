import { describe, it, expect } from 'vitest';
import { changedNames, sortEntries } from '../src/components/files/FolderList';

describe('sortEntries', () => {
  it('puts folders first, then A→Z with numbers in order', () => {
    const sorted = sortEntries([
      { name: 'file10', type: 'file' },
      { name: 'zeta', type: 'dir' },
      { name: 'file2', type: 'file' },
      { name: '.env', type: 'file' },
      { name: 'Alpha', type: 'dir' },
    ]).map((e) => e.name);
    expect(sorted).toEqual(['Alpha', 'zeta', '.env', 'file2', 'file10']);
  });

  it('sorts ten thousand entries without delay', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({
      name: `n${(i * 7919) % 10_000}`,
      type: 'file' as const,
    }));
    const start = performance.now();
    sortEntries(many);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('changedNames', () => {
  it('names the entries of a folder that are, or hold, a changed file', () => {
    const changed = new Set(['/p/src/a.ts', '/p/src/deep/b.ts', '/p/README.md', '/q/x']);
    expect([...changedNames('/p', changed)].sort()).toEqual(['README.md', 'src']);
    expect([...changedNames('/', changed)].sort()).toEqual(['p', 'q']);
    expect(changedNames('/p/src', changed).has('deep')).toBe(true);
  });
});
