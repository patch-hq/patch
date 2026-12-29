import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fillIndex,
  firstPrefix,
  NAME_RESULTS,
  NameIndex,
  NameQuery,
} from '../../src/hostSearch/names.js';
import { planUnits } from '../../src/hostSearch/units.js';

let dir: string;
const signal = new AbortController().signal;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-names-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const files = (names: string[]): void => {
  for (const n of names) {
    mkdirSync(join(dir, n, '..'), { recursive: true });
    writeFileSync(join(dir, n), '');
  }
};
const repo = (at: string): void => {
  mkdirSync(join(dir, at, '.git'), { recursive: true });
  writeFileSync(join(dir, at, '.git', 'HEAD'), 'ref: refs/heads/main\n');
};
const list = async (projects: string[] = [], opts = {}, outside = false): Promise<NameIndex> => {
  const index = new NameIndex();
  await fillIndex(index, planUnits(dir, projects, signal, {}, outside), signal, opts);
  return index;
};
const search = (
  paths: string[],
  query: string,
  opts = { folders: false, first: null as string | null },
) => {
  const index = new NameIndex();
  index.append(paths);
  index.finish(false);
  return new NameQuery(index, query, opts).answer();
};

describe('fillIndex', () => {
  it('lists everything under the root', async () => {
    files(['a.txt', 'sub/b.txt']);
    const index = await list();
    expect(index.paths.sort()).toEqual(['a.txt', 'sub/b.txt']);
    expect(index).toMatchObject({ capped: false, done: true });
  });

  it('at the cap keeps the earlier units whole and cuts the later ones, and says it is cut short', async () => {
    repo('proj');
    files(['proj/p1.txt', 'proj/p2.txt', 'cache1.txt', 'cache2.txt', 'cache3.txt']);
    const index = await list([join(dir, 'proj')], { max: 3 });
    expect(index.paths).toHaveLength(3);
    expect(index.paths.filter((p) => p.startsWith('proj/'))).toHaveLength(2);
    expect(index.capped).toBe(true);
    expect(new NameQuery(index, 'txt', { folders: false, first: null }).answer().truncated).toBe(
      true,
    );
  });

  it('fails a listing that ran out of time having read nothing', async () => {
    files(['a.txt']);
    await expect(list([], { timeoutMs: 0 })).rejects.toThrow(/timed out/);
  });

  it('stops reading when cancelled', async () => {
    files(['a.txt']);
    const stop = new AbortController();
    stop.abort();
    await expect(
      fillIndex(new NameIndex(), planUnits(dir, [], signal), stop.signal),
    ).rejects.toThrow(/cancelled/);
  });
});

describe('firstPrefix', () => {
  it('is relative inside the root, absolute outside it, and nothing for the root or a folder holding it', () => {
    expect(firstPrefix('/r', '/r/a/b')).toBe('a/b/');
    expect(firstPrefix('/r', '/elsewhere/a')).toBe('/elsewhere/a/');
    expect(firstPrefix('/r/a', '/r')).toBeNull();
    expect(firstPrefix('/r', '/r')).toBeNull();
    expect(firstPrefix('/r', '/')).toBeNull();
    expect(firstPrefix('/r', undefined)).toBeNull();
  });
});

describe('NameQuery', () => {
  const many = Array.from({ length: 150 }, (_, i) => `other/item${i}.ts`);

  it('puts matches under `first` before the others, however many others match', () => {
    const paths = [...many, 'mine/some/deeply/nested/folder/for-item-x.ts'];
    const plain = search(paths, 'item').files;
    expect(plain).not.toContain('mine/some/deeply/nested/folder/for-item-x.ts');
    const first = search(paths, 'item', { folders: false, first: 'mine/' });
    expect(first.files[0]).toBe('mine/some/deeply/nested/folder/for-item-x.ts');
    expect(first.files).toHaveLength(NAME_RESULTS);
    expect(first.truncated).toBe(true);
  });

  it('answers folders only when asked, and ranks them like files', () => {
    const paths = ['src/components/Button.tsx', 'src/utils/a.ts', 'README.md'];
    expect(search(paths, 'comp').folders).toBeUndefined();
    const r = search(paths, 'comp', { folders: true, first: null });
    expect(r.folders).toEqual(['src/components']);
    expect(search(paths, 'src', { folders: true, first: null }).folders!.sort()).toEqual([
      'src',
      'src/components',
      'src/utils',
    ]);
  });

  it('puts folders under `first` first too', () => {
    const paths = [...Array.from({ length: 120 }, (_, i) => `o${i}/lib/x.ts`), 'mine/lib/y.ts'];
    const r = search(paths, 'lib', { folders: true, first: 'mine/' });
    expect(r.folders![0]).toBe('mine/lib');
    expect(r.folders).toHaveLength(NAME_RESULTS);
  });
});

describe('a listing that grows', () => {
  it('answers from what is listed, and only again when that changes the answer', () => {
    const index = new NameIndex();
    const query = new NameQuery(index, 'item', { folders: false, first: null });
    expect(query.answer()).toMatchObject({ files: [], changed: false });
    index.append(['a/item.ts']);
    expect(query.answer()).toMatchObject({ files: ['a/item.ts'], changed: true });
    index.append(['b/other.ts']);
    expect(query.answer()).toMatchObject({ files: ['a/item.ts'], changed: false });
    index.append(['c/item2.ts']);
    expect(query.answer().files).toEqual(['a/item.ts', 'c/item2.ts']);
    expect(query.answer().changed).toBe(false);
  });

  it('tells a watcher each time the list grows, until it stops watching', () => {
    const index = new NameIndex();
    let calls = 0;
    const stop = index.watch(() => calls++);
    index.append(['a']);
    index.finish(false);
    stop();
    index.append(['b']);
    expect(calls).toBe(2);
  });

  it('takes the first unit as it streams, without waiting for the rest', async () => {
    repo('proj');
    files(['proj/a.txt', 'other.txt']);
    const index = new NameIndex();
    const sizes: number[] = [];
    index.watch(() => sizes.push(index.paths.length));
    await fillIndex(index, planUnits(dir, [join(dir, 'proj')], signal), signal);
    expect(index.paths).toEqual(['proj/a.txt', 'other.txt']);
    expect(sizes[0]).toBe(1);
  });

  it('lists a project outside the root with absolute paths, only when asked', async () => {
    const out = realpathSync(mkdtempSync(join(tmpdir(), 'patch-outside-')));
    try {
      writeFileSync(join(out, 'far.txt'), '');
      files(['near.txt']);
      expect((await list([out])).paths).toEqual(['near.txt']);
      expect((await list([out], {}, true)).paths).toEqual([join(out, 'far.txt'), 'near.txt']);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
