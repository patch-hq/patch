import { describe, expect, it } from 'vitest';
import { Best, scorePath } from '../../src/hostSearch/fuzzy.js';
import { verifyRipgrep } from '../../src/hostSearch/rg.js';

describe('scorePath', () => {
  it('needs the characters in order', () => {
    expect(scorePath('src/app.ts', 'apt')).not.toBeNull();
    expect(scorePath('src/app.ts', 'tpa')).toBeNull();
  });

  it('prefers a match in the file name over one spread through the folders', () => {
    expect(scorePath('src/app/util.ts', 'app')!).toBeLessThan(scorePath('app.ts', 'app')!);
    expect(scorePath('a/p/p/x.ts', 'app')).not.toBeNull();
    expect(scorePath('app.ts', 'app')!).toBeGreaterThan(scorePath('a/p/p/x.ts', 'app')!);
  });

  it('prefers consecutive characters and word starts', () => {
    expect(scorePath('foo_bar.ts', 'fb')!).toBeGreaterThan(scorePath('fxxbxx.ts', 'fb')!);
    expect(scorePath('abc.ts', 'ab')!).toBeGreaterThan(scorePath('axb.ts', 'ab')!);
  });

  it('prefers the shorter of two equal matches', () => {
    expect(scorePath('a.ts', 'a')!).toBeGreaterThan(scorePath('a-longer-name.ts', 'a')!);
  });
});

function rankPaths(lower: readonly string[], query: string, limit: number) {
  const top = new Best(limit);
  lower.forEach((p, i) => {
    const score = scorePath(p, query);
    if (score !== null) top.add(i, score);
  });
  return top;
}

describe('Best', () => {
  const lower = ['readme.md', 'src/read.ts', 'docs/readme-extra.md', 'unrelated.txt'];

  it('returns the best first, the count of all matches, and no more than the limit', () => {
    const all = rankPaths(lower, 'read', 10);
    expect(all.matched).toBe(4);
    expect(all.best.map((r) => lower[r.index])).toEqual([
      'readme.md',
      'src/read.ts',
      'docs/readme-extra.md',
      'unrelated.txt',
    ]);
    const top = rankPaths(lower, 'read', 2);
    expect(top.best).toHaveLength(2);
    expect(top.matched).toBe(4);
  });

  it('ranks 200,000 paths fast enough to answer a keystroke', () => {
    const paths = Array.from(
      { length: 200_000 },
      (_, i) => `packages/pkg${i % 500}/src/dir${i % 97}/file${i}.ts`,
    );
    const start = performance.now();
    const { best } = rankPaths(paths, 'pkg42file1', 100);
    const ms = performance.now() - start;
    expect(best.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1000);
  });
});

describe('verifyRipgrep', () => {
  it('runs the bundled rg and returns its version line', async () => {
    expect(await verifyRipgrep()).toMatch(/^ripgrep \d/);
  });
});
