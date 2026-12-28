// Host search sessions (spec/02 § Searching) on the real bundled `rg` over real files.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { PatchHostSearchRequestEvent, WireEvent } from '@patch/wire';
import { HOST_SEARCH_MAX_MATCHES, HostSearchManager } from '../../src/hostSearch/index.js';
import { MAX_NAME_INDEXES } from '../../src/hostSearch/names.js';

type Result = Extract<WireEvent, { type: 'patch.host_search.result' }>;
type Done = Extract<WireEvent, { type: 'patch.host_search.done' }>;

const logger = pino({ level: 'silent' });
let dir: string;
let frames: WireEvent[];
let mgr: HostSearchManager;
let projects: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-hostsearch-'));
  frames = [];
  projects = [];
  mgr = new HostSearchManager({ emit: (e) => frames.push(e), logger, projects: () => projects });
});
afterEach(() => {
  mgr.cancelAll();
  rmSync(dir, { recursive: true, force: true });
});

const doneOf = (id: string): Done | undefined =>
  frames.find((f): f is Done => f.type === 'patch.host_search.done' && f.searchId === id);
const resultsOf = (id: string): Result[] =>
  frames.filter((f): f is Result => f.type === 'patch.host_search.result' && f.searchId === id);

async function until(cond: () => unknown): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > 10_000) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function search(
  req: Omit<PatchHostSearchRequestEvent, 'type' | 'hostId' | 'searchId' | 'root'> & {
    searchId?: string;
    root?: string;
  },
): Promise<{
  matches: NonNullable<Result['matches']>;
  files: string[];
  folders: string[] | undefined;
  done: Done;
}> {
  const searchId = req.searchId ?? 's1';
  mgr.handle({
    type: 'patch.host_search.request',
    hostId: 'd1',
    searchId,
    root: dir,
    ...req,
  });
  await until(() => doneOf(searchId));
  const results = resultsOf(searchId);
  return {
    matches: results.flatMap((r) => r.matches ?? []),
    files: results.flatMap((r) => r.files ?? []),
    folders: results.find((r) => r.folders)?.folders,
    done: doneOf(searchId)!,
  };
}

describe('content search', () => {
  it('finds a literal substring and reports line, column and preview', async () => {
    writeFileSync(join(dir, 'a.ts'), 'const x = 1;\nfunction findMe() {}\n');
    const r = await search({ kind: 'content', query: 'findMe' });
    expect(r.matches).toEqual([
      { path: 'a.ts', line: 2, column: 10, preview: 'function findMe() {}' },
    ]);
    expect(r.done).toMatchObject({ ok: true });
  });

  it('is case-insensitive by default and case-sensitive when asked', async () => {
    writeFileSync(join(dir, 'a.txt'), 'Hello World\n');
    expect((await search({ kind: 'content', query: 'hello' })).matches).toHaveLength(1);
    const strict = await search({
      kind: 'content',
      query: 'hello',
      caseSensitive: true,
      searchId: 's2',
    });
    expect(strict.matches).toHaveLength(0);
  });

  it('searches literally, not as a regex', async () => {
    writeFileSync(join(dir, 'a.txt'), 'a.b matches literally\na*b would be a regex\n');
    expect((await search({ kind: 'content', query: 'a.b' })).matches).toHaveLength(1);
  });

  it('searches hidden files but never .git', async () => {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'config'), 'needle\n');
    writeFileSync(join(dir, '.env'), 'needle\n');
    expect((await search({ kind: 'content', query: 'needle' })).matches.map((m) => m.path)).toEqual(
      ['.env'],
    );
  });

  it('reads a path containing a colon', async () => {
    writeFileSync(join(dir, 'a:b.txt'), 'needle\n');
    expect((await search({ kind: 'content', query: 'needle' })).matches[0]?.path).toBe('a:b.txt');
  });

  it('truncates at the cap and says so', async () => {
    writeFileSync(
      join(dir, 'big.txt'),
      Array.from({ length: HOST_SEARCH_MAX_MATCHES + 50 }, () => 'needle').join('\n'),
    );
    const r = await search({ kind: 'content', query: 'needle' });
    expect(r.matches).toHaveLength(HOST_SEARCH_MAX_MATCHES);
    expect(r.done).toMatchObject({ ok: true, truncated: true });
  });

  it('a cancelled search sends nothing, done included', async () => {
    for (let i = 0; i < 50; i++) writeFileSync(join(dir, `f${i}.txt`), 'needle\n'.repeat(50));
    mgr.handle({
      type: 'patch.host_search.request',
      hostId: 'd1',
      searchId: 's1',
      root: dir,
      kind: 'content',
      query: 'needle',
    });
    mgr.handle({ type: 'patch.host_search.cancel', searchId: 's1' });
    await new Promise((r) => setTimeout(r, 300));
    expect(frames).toEqual([]);
  });

  it('refuses a missing root, a file as root, and a non-canonical path', async () => {
    expect(
      (await search({ kind: 'content', query: 'x', root: join(dir, 'nope') })).done,
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    writeFileSync(join(dir, 'f.txt'), 'x');
    expect(
      (await search({ kind: 'content', query: 'x', root: join(dir, 'f.txt'), searchId: 's2' }))
        .done,
    ).toMatchObject({ error: { code: 'not_a_directory' } });
    expect(
      (await search({ kind: 'content', query: 'x', root: 'relative/dir', searchId: 's3' })).done,
    ).toMatchObject({ error: { code: 'path_invalid' } });
  });

  it('stamps forSurfaceId onto every frame', async () => {
    writeFileSync(join(dir, 'a.txt'), 'needle\n');
    await search({ kind: 'content', query: 'needle', forSurfaceId: 'surf-1' });
    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((f) => 'forSurfaceId' in f && f.forSurfaceId === 'surf-1')).toBe(true);
  });
});

describe('name search', () => {
  function tree(): void {
    mkdirSync(join(dir, 'src', 'components'), { recursive: true });
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'x');
    writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
    writeFileSync(join(dir, 'src', 'components', 'Button.tsx'), 'x');
    writeFileSync(join(dir, 'src', 'buttons.md'), 'x');
    writeFileSync(join(dir, 'README.md'), 'x');
    writeFileSync(join(dir, '.env'), 'x');
    writeFileSync(join(dir, 'ignored.txt'), 'x');
  }

  it('ranks the file whose own name matches first, with paths relative to the root', async () => {
    tree();
    const r = await search({ kind: 'names', query: 'button', indexId: 'ix' });
    expect(r.files.slice(0, 2).sort()).toEqual(['src/buttons.md', 'src/components/Button.tsx']);
    expect(r.done).toMatchObject({ ok: true });
    expect(r.done.truncated).toBeUndefined();
  });

  it('lists hidden files, skips .git, and honours .gitignore in a repository', async () => {
    tree();
    const all = (await search({ kind: 'names', query: 'e', indexId: 'ix' })).files;
    expect(all).toContain('.env');
    expect(all.some((f) => f.startsWith('.git/'))).toBe(false);
    expect(
      (await search({ kind: 'names', query: 'ignore', indexId: 'ix', searchId: 's2' })).files,
    ).toEqual(['.gitignore']);
  });

  it('answers a typed path fragment by its folders', async () => {
    tree();
    expect((await search({ kind: 'names', query: 'comp/btn', indexId: 'ix' })).files).toEqual([
      'src/components/Button.tsx',
    ]);
  });

  it('lists the files once per session and answers each keystroke from that list', async () => {
    tree();
    await search({ kind: 'names', query: 'b', indexId: 'ix' });
    writeFileSync(join(dir, 'late.txt'), 'x');
    expect(
      (await search({ kind: 'names', query: 'late', indexId: 'ix', searchId: 's2' })).files,
    ).toEqual([]);
    mgr.handle({ type: 'patch.host_search.close', hostId: 'd1', indexId: 'ix' });
    expect(
      (await search({ kind: 'names', query: 'late', indexId: 'ix', searchId: 's3' })).files,
    ).toEqual(['late.txt']);
  });

  it('lists again when the same session asks about another root', async () => {
    tree();
    mkdirSync(join(dir, 'other'));
    writeFileSync(join(dir, 'other', 'only.txt'), 'x');
    await search({ kind: 'names', query: 'b', indexId: 'ix' });
    const r = await search({
      kind: 'names',
      query: 'only',
      indexId: 'ix',
      root: join(dir, 'other'),
      searchId: 's2',
    });
    expect(r.files).toEqual(['only.txt']);
  });

  it('keeps at most a few sessions, dropping the oldest', async () => {
    writeFileSync(join(dir, 'a.txt'), 'x');
    for (let i = 0; i <= MAX_NAME_INDEXES; i++) {
      await search({ kind: 'names', query: 'a', indexId: `ix${i}`, searchId: `s${i}` });
    }
    writeFileSync(join(dir, 'new.txt'), 'x');
    // The oldest session was dropped, so it lists again and sees the new file; a newer one does not.
    const oldest = await search({ kind: 'names', query: 'new', indexId: 'ix0', searchId: 'sa' });
    const newest = await search({
      kind: 'names',
      query: 'new',
      indexId: `ix${MAX_NAME_INDEXES}`,
      searchId: 'sb',
    });
    expect([oldest.files, newest.files]).toEqual([['new.txt'], []]);
  });

  it('says when more than the best hundred matched', async () => {
    for (let i = 0; i < 130; i++) writeFileSync(join(dir, `file${i}.txt`), 'x');
    const r = await search({ kind: 'names', query: 'file', indexId: 'ix' });
    expect(r.files).toHaveLength(100);
    expect(r.done).toMatchObject({ ok: true, truncated: true });
  });

  it('a cancelled keystroke sends nothing but the session survives for the next', async () => {
    tree();
    mgr.handle({
      type: 'patch.host_search.request',
      hostId: 'd1',
      searchId: 's1',
      root: dir,
      kind: 'names',
      query: 'b',
      indexId: 'ix',
    });
    mgr.handle({ type: 'patch.host_search.cancel', searchId: 's1' });
    const r = await search({ kind: 'names', query: 'readme', indexId: 'ix', searchId: 's2' });
    expect(r.files).toEqual(['README.md']);
    expect(doneOf('s1')).toBeUndefined();
  });
});

describe('over a root holding projects', () => {
  function nested(): void {
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.gitignore'), 'inner/\n');
    mkdirSync(join(dir, 'inner', '.git'), { recursive: true });
    writeFileSync(join(dir, 'inner', '.git', 'HEAD'), 'x');
    writeFileSync(join(dir, 'inner', 'needle.ts'), 'const needle = 1;\n');
    writeFileSync(join(dir, 'top.ts'), 'const needle = 2;\n');
  }

  it('finds a repository the outer ignore file hides, by name and by content', async () => {
    nested();
    expect((await search({ kind: 'names', query: 'needle', indexId: 'ix' })).files).toEqual([
      'inner/needle.ts',
    ]);
    const hits = (await search({ kind: 'content', query: 'needle', searchId: 's2' })).matches;
    expect(hits.map((h) => h.path).sort()).toEqual(['inner/needle.ts', 'top.ts']);
  });

  it('answers folders only when asked', async () => {
    mkdirSync(join(dir, 'src', 'lib'), { recursive: true });
    writeFileSync(join(dir, 'src', 'lib', 'a.ts'), 'x');
    expect((await search({ kind: 'names', query: 'lib', indexId: 'ix' })).folders).toBeUndefined();
    const r = await search({
      kind: 'names',
      query: 'lib',
      indexId: 'ix',
      folders: true,
      searchId: 's2',
    });
    expect(r.folders).toEqual(['src/lib']);
  });

  it('puts the current project first, and ignores one that is not under the root', async () => {
    for (const p of ['mine', 'zzz']) mkdirSync(join(dir, p));
    for (let i = 0; i < 120; i++) writeFileSync(join(dir, 'zzz', `item${i}.ts`), 'x');
    writeFileSync(join(dir, 'mine', 'some-long-item-name-x.ts'), 'x');
    const first = await search({
      kind: 'names',
      query: 'item',
      indexId: 'ix',
      first: join(dir, 'mine'),
    });
    expect(first.files[0]).toBe('mine/some-long-item-name-x.ts');
    const outside = await search({
      kind: 'names',
      query: 'item',
      indexId: 'ix',
      first: tmpdir(),
      searchId: 's2',
    });
    expect(outside.files).not.toContain('mine/some-long-item-name-x.ts');
  });

  it('answers from the units listed so far, and sends nothing when more listed changes nothing', async () => {
    mkdirSync(join(dir, 'proj', '.git'), { recursive: true });
    writeFileSync(join(dir, 'proj', '.git', 'HEAD'), 'x');
    writeFileSync(join(dir, 'proj', 'item.ts'), 'x');
    for (let i = 0; i < 50; i++) writeFileSync(join(dir, `noise${i}.txt`), 'x');
    projects = [join(dir, 'proj')];
    const r = await search({ kind: 'names', query: 'item', indexId: 'ix' });
    expect(r.files).toEqual(['proj/item.ts']);
    expect(resultsOf('s1')).toHaveLength(1);
  });

  it('answers a growing list a bounded number of times, and ends on the full answer', async () => {
    const root = join(dir, 'many');
    projects = Array.from({ length: 60 }, (_, i) => join(root, `p${i}`));
    projects.forEach((p, i) => {
      mkdirSync(p, { recursive: true });
      writeFileSync(join(p, `item${i}.ts`), 'x');
    });
    await search({ kind: 'names', query: 'item', indexId: 'ix', root });
    expect(resultsOf('s1').at(-1)!.files).toHaveLength(60);
    expect(resultsOf('s1').length).toBeLessThan(15);
  });

  it('searches projects outside the root when asked, naming their files by absolute path', async () => {
    const out = realpathSync(mkdtempSync(join(tmpdir(), 'patch-outside-')));
    try {
      writeFileSync(join(out, 'far-needle.ts'), 'const needle = 1;\n');
      mkdirSync(join(dir, 'root'));
      writeFileSync(join(dir, 'root', 'near.ts'), 'x');
      projects = [out];
      const root = join(dir, 'root');
      const plain = await search({ kind: 'names', query: 'needle', indexId: 'a', root });
      expect(plain.files).toEqual([]);
      const wide = await search({
        kind: 'names',
        query: 'needle',
        indexId: 'b',
        root,
        outsideProjects: true,
        searchId: 's2',
      });
      expect(wide.files).toEqual([join(out, 'far-needle.ts')]);
      const text = await search({
        kind: 'content',
        query: 'needle',
        root,
        outsideProjects: true,
        searchId: 's3',
      });
      expect(text.matches.map((m) => m.path)).toEqual([join(out, 'far-needle.ts')]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
