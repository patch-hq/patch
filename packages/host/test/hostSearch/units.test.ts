import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fillIndex, NameIndex } from '../../src/hostSearch/names.js';
import { MAX_UNITS, planUnits, protectedGlobs, settle } from '../../src/hostSearch/units.js';

let dir: string;
const signal = new AbortController().signal;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-units-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const files = (...names: string[]): void => {
  for (const n of names) {
    mkdirSync(join(dir, n, '..'), { recursive: true });
    writeFileSync(join(dir, n), '');
  }
};
const repo = (at: string): void => {
  mkdirSync(join(dir, at, '.git'), { recursive: true });
  writeFileSync(join(dir, at, '.git', 'HEAD'), 'ref: refs/heads/main\n');
};
const at = (...p: string[]) => join(dir, ...p);
const plan = (projects: string[], root = dir, where = {}, outside = false) =>
  settle(planUnits(root, projects, signal, where, outside));
const rels = async (projects: string[], root = dir) =>
  (await plan(projects, root)).units.map((u) => u.rel);
const listed = async (projects: string[], root = dir, opts = {}) => {
  const index = new NameIndex();
  await fillIndex(index, planUnits(root, projects, signal), signal, opts);
  return index.paths;
};

describe('the order a root is looked at', () => {
  it('lists project folders by recent use, then the repositories inside them, then the rest', async () => {
    repo('a');
    repo('b');
    repo('a/nested');
    files('a/x.ts', 'b/y.ts', 'a/nested/z.ts', 'loose.ts');
    expect(await rels([at('b'), at('a')])).toEqual(['b', 'a', 'a/nested', '']);
  });

  it('lists each file once, in the unit that owns it', async () => {
    repo('a');
    repo('a/nested');
    files('a/x.ts', 'a/nested/z.ts', 'loose.ts');
    const paths = await listed([at('a')]);
    expect(paths.sort()).toEqual(['a/nested/z.ts', 'a/x.ts', 'loose.ts']);
  });

  it('puts the root last when it is a project but no repository, so its caches never fill the limit', async () => {
    repo('proj');
    files('proj/mine.ts');
    for (let i = 0; i < 20; i++) files(`caches/c${i}.js`);
    const found = await listed([dir, at('proj')], dir, { max: 5 });
    expect(found).toContain('proj/mine.ts');
    expect(found).toHaveLength(5);
  });

  it('puts a repository root first', async () => {
    repo('.');
    repo('inner');
    files('top.ts', 'inner/i.ts');
    expect(await rels([at('inner')])).toEqual(['', 'inner']);
  });

  it('puts a plain project that holds other units after them', async () => {
    repo('group/one');
    files('group/one/f.ts', 'group/g.ts');
    expect(await rels([at('group'), at('group/one')])).toEqual(['group/one', 'group', '']);
  });
});

describe('ignore files', () => {
  it('finds a repository an outer .gitignore ignores, and lists it by its own rules', async () => {
    repo('.');
    writeFileSync(at('.gitignore'), 'nested/\n');
    repo('nested');
    writeFileSync(at('nested', '.gitignore'), 'own.log\n');
    files('nested/src/a.ts', 'nested/own.log', 'top.ts');
    expect((await listed([])).sort()).toEqual([
      '.gitignore',
      'nested/.gitignore',
      'nested/src/a.ts',
      'top.ts',
    ]);
  });

  it('still applies the outer ignore file to a plain subfolder of a repository', async () => {
    repo('.');
    writeFileSync(at('.gitignore'), 'dist/\n');
    files('pkg/src/a.ts', 'pkg/dist/out.js');
    expect(await listed([at('pkg')], at('pkg'))).toEqual(['src/a.ts']);
  });

  it('lists a plain project folder the outer repository ignores altogether', async () => {
    repo('.');
    writeFileSync(at('.gitignore'), 'work/\n');
    files('work/src/a.ts');
    expect((await listed([at('work')])).sort()).toEqual(['.gitignore', 'work/src/a.ts']);
  });
});

describe('discovery', () => {
  it('does not take package checkouts or hidden folders for projects', async () => {
    repo('proj');
    repo('proj/node_modules/dep');
    repo('proj/.cache/thing');
    repo('proj/real');
    expect(await rels([at('proj')])).toEqual(['proj', 'proj/real', '']);
  });

  it('looks only inside projects and a repository root', async () => {
    repo('stray');
    expect(await rels([])).toEqual(['']);
  });

  it('leaves a linked worktree to its parent unless it is a project', async () => {
    repo('main');
    mkdirSync(at('main', 'wt'));
    writeFileSync(at('main', 'wt', '.git'), 'gitdir: elsewhere\n');
    files('main/wt/w.ts', 'main/m.ts');
    expect(await rels([at('main')])).toEqual(['main', '']);
    expect(await rels([at('main'), at('main/wt')])).toEqual(['main', 'main/wt', '']);
  });

  it('drops the least recently used units past the limit and says so', async () => {
    const names = Array.from({ length: MAX_UNITS + 2 }, (_, i) => `p${i}`);
    for (const n of names) repo(n);
    const plan_ = await plan(names.map((n) => at(n)));
    expect(plan_.capped).toBe(true);
    const kept = plan_.units.map((u) => u.rel);
    expect(kept).toContain('p0');
    expect(kept).not.toContain(`p${MAX_UNITS + 1}`);
    expect(plan_.units).toHaveLength(MAX_UNITS + 1);
  });
});

describe('stages', () => {
  const rels_ = async (stage: Promise<{ units: { rel: string }[] }>) =>
    (await stage).units.map((u) => u.rel);

  it('has the most recent project and what it holds first, the other projects next, the rest of the root last', async () => {
    repo('proj');
    repo('proj/inner');
    repo('second');
    repo('elsewhere');
    files('proj/a.ts', 'elsewhere/e.ts', 'loose.ts');
    const [lead, others, later] = planUnits(dir, [at('proj'), at('second'), dir], signal);
    expect(await rels_(lead!)).toEqual(['proj', 'proj/inner']);
    expect(await rels_(others!)).toEqual(['second']);
    expect(await rels_(later!)).toEqual(['elsewhere', '']);
  });

  it('has no lead stage when the most recent project holds another, so it comes after it', async () => {
    repo('group/one');
    const [lead, others] = planUnits(dir, [at('group'), at('group/one')], signal);
    expect(await rels_(lead!)).toEqual([]);
    expect(await rels_(others!)).toEqual(['group/one', 'group']);
  });

  it('has nothing before the last stage for a repository root, which is listed first', async () => {
    repo('.');
    repo('proj');
    const [lead, others, later] = planUnits(dir, [at('proj')], signal);
    expect([await rels_(lead!), await rels_(others!)]).toEqual([[], []]);
    expect(await rels_(later!)).toEqual(['', 'proj']);
  });
});

describe('where a project sits', () => {
  it('takes projects outside the root as units with absolute paths, only when asked', async () => {
    const out = realpathSync(mkdtempSync(join(tmpdir(), 'patch-outside-')));
    try {
      repo('sub');
      expect((await plan([out], at('sub'))).units.map((u) => u.rel)).toEqual(['']);
      const asked = await plan([out, tmpdir(), '/'], at('sub'), {}, true);
      expect(asked.units.map((u) => u.rel)).toEqual(['', out]);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('ignores a project outside the root, and one that is the root or holds it', async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'patch-outside-')));
    try {
      repo('sub');
      files('sub/f.ts');
      expect(await rels([outside, dir, tmpdir(), '/'], at('sub'))).toEqual(['']);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('copes with a project that no longer exists and with a symlink loop', async () => {
    repo('a');
    files('a/x.ts');
    symlinkSync(dir, at('a', 'loop'));
    symlinkSync(at('a'), at('link-to-a'));
    expect(await rels([at('gone'), at('a'), at('link-to-a')])).toEqual(['a', '']);
    expect((await listed([at('a')])).sort()).toEqual(['a/x.ts']);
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
  });

  it('leaves the protected folders of a home out of its listing, but not one asked for', async () => {
    files('keep.txt', 'Library/x.txt', 'Pictures/p.png', 'Documents/d.txt');
    const where = { home: dir, platform: 'darwin' as const };
    const listIn = async (root: string): Promise<string[]> => {
      const index = new NameIndex();
      await fillIndex(index, planUnits(root, [], signal, where), signal, where);
      return index.paths;
    };
    expect((await listIn(dir)).sort()).toEqual(['Documents/d.txt', 'keep.txt']);
    expect(await listIn(at('Library'))).toEqual(['x.txt']);
  });
});
