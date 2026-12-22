import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildIndex, listFiles, protectedGlobs, searchNames } from '../../src/hostSearch/names.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-names-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const files = (names: string[]): void => {
  for (const n of names) {
    mkdirSync(join(dir, n, '..'), { recursive: true });
    writeFileSync(join(dir, n), '');
  }
};

describe('listFiles', () => {
  it('lists everything under the root', async () => {
    files(['a.txt', 'sub/b.txt']);
    const listing = await listFiles(dir, () => {});
    expect(listing.paths.sort()).toEqual(['a.txt', 'sub/b.txt']);
    expect(listing.capped).toBe(false);
  });

  it('stops at the cap and says the list is cut short, which a search reports as truncated', async () => {
    files(Array.from({ length: 30 }, (_, i) => `f${i}.txt`));
    const listing = await listFiles(dir, () => {}, { max: 10 });
    expect(listing.paths).toHaveLength(10);
    expect(listing.capped).toBe(true);
    const found = searchNames(buildIndex(dir, listing), 'f1');
    expect(found.truncated).toBe(true);
  });

  it('stops a listing that runs too long, and fails one that got nothing', async () => {
    files(['a.txt']);
    await expect(listFiles(dir, () => {}, { timeoutMs: 0 })).rejects.toThrow(/timed out/);
  });

  it('leaves out the protected macOS folders of a home it lists, but not one asked for', async () => {
    files(['keep.txt', 'Library/x.txt', 'Pictures/p.png', 'Documents/d.txt']);
    const home = await listFiles(dir, () => {}, { home: dir, platform: 'darwin' });
    expect(home.paths.sort()).toEqual(['Documents/d.txt', 'keep.txt']);
    const inside = await listFiles(join(dir, 'Library'), () => {}, {
      home: dir,
      platform: 'darwin',
    });
    expect(inside.paths).toEqual(['x.txt']);
  });
});

describe('protectedGlobs', () => {
  it('does nothing off macOS, outside the home, or from inside a protected folder', () => {
    expect(protectedGlobs('/home/u', '/home/u', 'linux')).toEqual([]);
    expect(protectedGlobs('/elsewhere', '/Users/u', 'darwin')).toEqual([]);
    expect(protectedGlobs('/Users/u/Library/Caches', '/Users/u', 'darwin')).toEqual([]);
    expect(protectedGlobs('/Users/u/Documents', '/Users/u', 'darwin')).toEqual([]);
  });

  it('anchors each protected folder under a root above the home', () => {
    expect(protectedGlobs('/Users', '/Users/u', 'darwin')).toContain('!/u/Library');
    expect(protectedGlobs('/Users/u', '/Users/u', 'darwin')).toEqual([
      '--glob',
      '!/Library',
      '--glob',
      '!/Pictures',
      '--glob',
      '!/Music',
      '--glob',
      '!/Movies',
      '--glob',
      '!/.Trash',
    ]);
  });
});
