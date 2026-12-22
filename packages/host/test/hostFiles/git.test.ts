// What git says about a path (spec/02 § Files — head, status). Real repositories in temp dirs.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { head, status } from '../../src/hostFiles/git.js';
import { contentVersion } from '../../src/hostFiles/errors.js';

let dir: string;

const git = (...args: string[]): void => {
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, stdio: 'ignore' },
  );
};

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'patch-git-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function repoWithCommit(): void {
  git('init', '-q');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'b.ts'), 'b\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
}

describe('head', () => {
  it('returns the committed content, not the working tree, with its version', async () => {
    repoWithCommit();
    writeFileSync(join(dir, 'a.txt'), 'two\n');
    expect(await head(join(dir, 'a.txt'))).toEqual({
      hasBaseline: true,
      content: 'one\n',
      version: contentVersion('one\n'),
    });
  });

  it('reads a file in a subfolder', async () => {
    repoWithCommit();
    expect((await head(join(dir, 'src', 'b.ts'))).content).toBe('b\n');
  });

  it('has no baseline for an untracked file, outside a repository, or in a repository with no commit', async () => {
    expect(await head(join(dir, 'x.txt'))).toEqual({ hasBaseline: false });
    git('init', '-q');
    writeFileSync(join(dir, 'x.txt'), 'x');
    expect(await head(join(dir, 'x.txt'))).toEqual({ hasBaseline: false });
    git('add', '.');
    git('commit', '-q', '-m', 'one');
    writeFileSync(join(dir, 'new.txt'), 'n');
    expect(await head(join(dir, 'new.txt'))).toEqual({ hasBaseline: false });
  });

  it('refuses a binary file at HEAD', async () => {
    git('init', '-q');
    writeFileSync(join(dir, 'bin'), Buffer.from([1, 0, 2]));
    git('add', '.');
    git('commit', '-q', '-m', 'bin');
    await expect(head(join(dir, 'bin'))).rejects.toMatchObject({ code: 'binary' });
  });
});

describe('status', () => {
  it('lists modified, added and untracked paths as absolute paths', async () => {
    repoWithCommit();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(dir, 'src', 'new.ts'), 'n\n');
    writeFileSync(join(dir, 'staged.txt'), 's\n');
    git('add', 'staged.txt');
    const res = await status(dir);
    expect(res.repo).toBe(true);
    expect([...res.changed].sort()).toEqual(
      [join(dir, 'a.txt'), join(dir, 'src', 'new.ts'), join(dir, 'staged.txt')].sort(),
    );
    expect(res.truncated).toBe(false);
  });

  it('lists nothing for a clean tree, and only what is under the asked folder', async () => {
    repoWithCommit();
    expect((await status(dir)).changed).toEqual([]);
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    writeFileSync(join(dir, 'src', 'b.ts'), 'x\n');
    expect((await status(join(dir, 'src'))).changed).toEqual([join(dir, 'src', 'b.ts')]);
  });

  it('names a renamed file by its new path', async () => {
    repoWithCommit();
    git('mv', 'a.txt', 'z.txt');
    expect((await status(dir)).changed).toEqual([join(dir, 'z.txt')]);
  });

  it('says it is not a repository, rather than an empty answer', async () => {
    expect(await status(dir)).toEqual({ repo: false, changed: [], truncated: false });
  });

  it('caps a huge change list and says so', async () => {
    git('init', '-q');
    for (let i = 0; i < 12; i++) writeFileSync(join(dir, `f${i}`), '');
    const res = await status(dir, 5);
    expect(res.changed).toHaveLength(5);
    expect(res.truncated).toBe(true);
  });
});
