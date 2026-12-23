// A repository the host did not create runs nothing. Real hostile repositories in temp dirs;
// each attack is first shown to work with plain git, so a passing test means something.

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS, sweepAgentWorktrees } from '../src/cleanup.js';
import { head, status } from '../src/hostFiles/git.js';
import { gitOrigin } from '../src/memoryProject.js';
import { git, gitOutput } from '../src/safeGit.js';

let root: string;
let repo: string;
let marker: string;
let touches: number;

const sh = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'protocol.file.allow=always', ...args],
    { cwd, stdio: 'pipe' },
  ).toString();

function init(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

/** A command that leaves the marker behind, then passes its input through. */
const payload = (): string => `touch ${marker}; cat`;

/** A new mtime makes git read the file again, which is when filters run. */
function touch(file: string): void {
  const t = new Date(Date.UTC(2000, 0, ++touches));
  utimesSync(file, t, t);
}

/** Plain git in `cwd` must set the marker off; it is removed again. */
function control(cwd: string, ...args: string[]): void {
  spawnSync('git', args, { cwd, stdio: 'ignore' });
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'safe-git-')));
  marker = join(root, 'marker');
  touches = 0;
  writeFileSync(join(root, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'));
  repo = init('repo');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('a hostile repository runs nothing', () => {
  it('core.fsmonitor', async () => {
    sh(repo, 'config', 'core.fsmonitor', `touch ${marker}; false`);
    control(repo, 'status');
    await status(repo);
    expect(existsSync(marker)).toBe(false);
  });

  it('a hook', async () => {
    const hook = join(repo, '.git', 'hooks', 'post-index-change');
    writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(hook, 0o755);
    touch(join(repo, 'a.txt'));
    control(repo, 'status');
    touch(join(repo, 'a.txt'));
    await status(repo);
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    ['clean', 'evil'],
    ['clean', 'a=b.c'],
    ['process', 'evil'],
    ['process', 'a=b.c'],
  ])('a required %s filter named %s', async (kind, name) => {
    writeFileSync(join(repo, '.gitattributes'), `* filter=${name}\n`);
    sh(repo, 'config', `filter.${name}.${kind}`, payload());
    sh(repo, 'config', `filter.${name}.required`, 'true');
    touch(join(repo, 'a.txt'));
    control(repo, 'status');
    touch(join(repo, 'a.txt'));
    expect((await status(repo)).changed).toEqual([join(repo, '.gitattributes')]);
    expect(existsSync(marker)).toBe(false);
  });

  it('a filter from an included file, selected by info/attributes', async () => {
    writeFileSync(join(repo, '.git', 'extra'), `[filter "x"]\n\tclean = "${payload()}"\n`);
    sh(repo, 'config', 'include.path', 'extra');
    writeFileSync(join(repo, '.git', 'info', 'attributes'), '* filter=x\n');
    touch(join(repo, 'a.txt'));
    control(repo, 'status');
    touch(join(repo, 'a.txt'));
    await status(repo);
    expect(existsSync(marker)).toBe(false);
  });

  it('textconv, an external diff and a pager', async () => {
    writeFileSync(join(repo, '.gitattributes'), '*.txt diff=x\n');
    sh(repo, 'config', 'diff.x.textconv', payload());
    sh(repo, 'config', 'diff.external', payload());
    sh(repo, 'config', 'core.pager', payload());
    writeFileSync(join(repo, 'a.txt'), 'b\n');
    control(repo, 'diff');
    expect((await head(join(repo, 'a.txt'))).content).toBe('a\n');
    await status(repo);
    expect(existsSync(marker)).toBe(false);
  });

  it("a submodule's own config", async () => {
    const sub = init('sub');
    sh(repo, 'submodule', 'add', '-q', sub, 'm');
    sh(repo, 'commit', '-q', '-m', 'sub');
    sh(join(repo, 'm'), 'config', 'filter.z.clean', payload());
    writeFileSync(join(repo, '.git', 'modules', 'm', 'info', 'attributes'), '* filter=z\n');
    touch(join(repo, 'm', 'a.txt'));
    control(repo, 'status');
    touch(join(repo, 'm', 'a.txt'));
    await status(repo);
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    ['core.sshCommand', () => ({ 'remote.origin.url': 'ssh://x/y', 'core.sshCommand': payload() })],
    [
      'remote.uploadpack',
      () => ({ 'remote.origin.url': repo, 'remote.origin.uploadpack': payload() }),
    ],
    [
      'an ext:: remote',
      () => ({
        'remote.origin.url': `ext::sh -c touch% ${marker}`,
        'protocol.ext.allow': 'always',
      }),
    ],
  ])('a lazy fetch through %s', async (_name, config: () => Record<string, string>) => {
    const partial = init('partial');
    const settings = {
      'core.repositoryformatversion': '1',
      'extensions.partialClone': 'origin',
      'remote.origin.promisor': 'true',
      ...config(),
    };
    for (const [key, value] of Object.entries(settings)) sh(partial, 'config', key, value);
    const blob = sh(partial, 'rev-parse', 'HEAD:a.txt').trim();
    rmSync(join(partial, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
    control(partial, 'cat-file', 'blob', 'HEAD:./a.txt');
    await expect(head(join(partial, 'a.txt'))).rejects.toThrow('git cat-file');
    expect(existsSync(marker)).toBe(false);
  });

  it('reading the origin', async () => {
    sh(repo, 'config', 'remote.origin.url', 'https://example.test/r.git');
    sh(repo, 'config', 'core.fsmonitor', `touch ${marker}`);
    expect(await gitOrigin(repo)).toBe('https://example.test/r.git');
    expect(existsSync(marker)).toBe(false);
  });
});

describe('the worktree sweep', () => {
  const sweep = () =>
    sweepAgentWorktrees({
      folders: [repo],
      cutoff: Date.now() + DAY_MS,
      logger: pino({ level: 'silent' }),
    });

  function pushedWorktree(): string {
    const remote = join(root, 'remote.git');
    sh(root, 'init', '-q', '--bare', remote);
    sh(repo, 'remote', 'add', 'origin', remote);
    sh(repo, 'push', '-q', 'origin', 'main');
    const path = join(root, 'wt');
    sh(repo, 'worktree', 'add', '-q', '-b', 'b', path);
    return path;
  }

  it("runs no filter from the worktree's own config, checking or removing it", async () => {
    const path = pushedWorktree();
    sh(repo, 'config', 'extensions.worktreeConfig', 'true');
    sh(path, 'config', '--worktree', 'filter.w.clean', payload());
    writeFileSync(join(repo, '.git', 'info', 'attributes'), '* filter=w\n');
    touch(join(path, 'a.txt'));
    control(path, 'status');
    touch(join(path, 'a.txt'));
    expect((await sweep()).removed).toEqual([path]);
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps a worktree holding a nested repository, and runs none of its config', async () => {
    const path = pushedWorktree();
    const nested = join(path, 'm');
    mkdirSync(nested);
    sh(nested, 'init', '-q');
    writeFileSync(join(nested, 'a.txt'), 'a\n');
    sh(nested, 'add', '.');
    sh(nested, 'commit', '-q', '-m', 'init');
    sh(path, 'add', 'm');
    sh(path, 'commit', '-q', '-m', 'link');
    sh(path, 'push', '-q', 'origin', 'b');
    sh(nested, 'config', 'core.fsmonitor', `touch ${marker}; false`);
    control(path, 'status');
    const result = await sweep();
    expect(result.removed).toEqual([]);
    expect(result.kept[0]?.reason).toContain('submodules');
    expect(existsSync(marker)).toBe(false);
  });
});

describe("the user's own git config", () => {
  it('still applies, except that its filters do not run', async () => {
    const excludes = join(root, 'ignore');
    writeFileSync(excludes, 'ignored.txt\n');
    writeFileSync(
      join(root, 'gitconfig'),
      `[core]\n\texcludesFile = ${excludes}\n[filter "g"]\n\tclean = "${payload()}"\n`,
    );
    writeFileSync(join(repo, '.git', 'info', 'attributes'), '* filter=g\n');
    writeFileSync(join(repo, 'ignored.txt'), 'x');
    touch(join(repo, 'a.txt'));
    control(repo, 'status');
    touch(join(repo, 'a.txt'));
    expect((await status(repo)).changed).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('failures are loud', () => {
  it('throws for a folder git cannot enter', async () => {
    await expect(git(join(root, 'gone'), ['rev-parse'])).rejects.toThrow('git config in');
  });

  it('throws when the output does not fit', async () => {
    await expect(git(repo, ['cat-file', 'blob', 'HEAD:a.txt'], 1)).rejects.toThrow('git failed');
  });

  it('gitOutput throws on a non-zero exit', async () => {
    await expect(gitOutput(repo, ['rev-parse', '--verify', 'nope'])).rejects.toThrow(
      'git rev-parse',
    );
  });
});
