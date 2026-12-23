import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { codexUntrustedConfig } from '../src/codexBackend.js';
import { FolderTrust, withFolderTrust } from '../src/folderTrust.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';

let root: string;
let home: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'folder-trust-')));
  home = join(root, 'patch-home');
});

const dir = (...parts: string[]): string => {
  const path = join(root, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};
const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'ignore',
  });
};
const repo = (name: string): string => {
  const path = dir(name);
  git(path, 'init', '-q');
  git(path, 'commit', '-q', '--allow-empty', '-m', 'init');
  return path;
};

describe('FolderTrust', () => {
  it('trusts a listed folder and what is beneath it, not a sibling sharing its prefix', () => {
    const app = dir('app');
    const trust = new FolderTrust(home, () => [app]);
    expect(trust.isTrusted(app)).toBe(true);
    expect(trust.isTrusted(dir('app', 'src'))).toBe(true);
    expect(trust.isTrusted(dir('app-other'))).toBe(false);
    expect(trust.isTrusted(root)).toBe(false);
  });

  it('trusts a listed home or temp folder itself, never what is beneath it', () => {
    const trust = new FolderTrust(dir('patch-home'), () => [tmpdir()]);
    expect(trust.isTrusted(tmpdir())).toBe(true);
    expect(trust.isTrusted(dir('cloned'))).toBe(false);
  });

  it('judges real paths: a symlink or `..` out of a listed folder is not beneath it', () => {
    const app = dir('app');
    const outside = dir('outside');
    symlinkSync(outside, join(app, 'link'));
    const trust = new FolderTrust(home, () => [app]);
    expect(trust.isTrusted(join(app, 'link'))).toBe(false);
    expect(trust.isTrusted(`${app}/../outside`)).toBe(false);
  });

  it('trusts the worktrees a listed repository lists', () => {
    const main = repo('main');
    const tree = join(root, 'tree');
    git(main, 'worktree', 'add', '-q', tree);
    const trust = new FolderTrust(home, () => [main]);
    expect(trust.isTrusted(tree)).toBe(true);
    mkdirSync(join(tree, 'src'));
    expect(trust.isTrusted(join(tree, 'src'))).toBe(true);
  });

  it('does not take the word of a .git file', () => {
    const main = repo('main');
    git(main, 'worktree', 'add', '-q', join(root, 'tree'));
    const forged = dir('forged');
    writeFileSync(join(forged, '.git'), `gitdir: ${main}/.git/worktrees/tree\n`);
    expect(new FolderTrust(home, () => [main]).isTrusted(forged)).toBe(false);
  });

  it("trusts patch's own scratch folders", () => {
    const trust = new FolderTrust(home);
    expect(trust.isTrusted(dir('patch-home', 'threads', 'manager'))).toBe(true);
  });

  it('seeds once, writes a private file, and keeps trust and untrust', () => {
    const app = dir('app');
    const later = dir('later');
    new FolderTrust(home, () => [app]);
    const seed = vi.fn(() => [later]);
    const trust = new FolderTrust(home, seed);
    expect(seed).not.toHaveBeenCalled();
    expect(trust.isTrusted(later)).toBe(false);
    trust.trust(later);
    expect(trust.untrust(app)).toBe(true);
    const reread = new FolderTrust(home);
    expect(reread.isTrusted(later)).toBe(true);
    expect(reread.isTrusted(app)).toBe(false);
    const file = join(home, 'trusted-folders.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ folders: [later] });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('calls a missing folder neither trusted nor untrusted, and reports changes', () => {
    const trust = new FolderTrust(home);
    const changed = vi.fn();
    trust.onChange(changed);
    const app = dir('app');
    expect(trust.isUntrusted(app)).toBe(true);
    expect(trust.isUntrusted(join(root, 'gone'))).toBe(false);
    trust.trust(app);
    expect(trust.isUntrusted(app)).toBe(false);
    trust.untrust(app);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('refuses a damaged file rather than reading it as empty', () => {
    mkdirSync(home);
    writeFileSync(join(home, 'trusted-folders.json'), '{nope');
    expect(() => new FolderTrust(home)).toThrow('trusted folder list');
  });
});

describe('what an untrusted folder changes', () => {
  it('starts every run and process with the user settings only', async () => {
    const app = dir('app');
    const run = vi.fn();
    const openChatSession = vi.fn();
    const trust = new FolderTrust(home);
    const backend = withFolderTrust({ run, openChatSession }, trust);
    const opts = { cwd: app } as SdkRunOptions;
    backend.run(opts);
    await backend.openChatSession!(opts);
    expect(run).toHaveBeenLastCalledWith({ cwd: app, settingSources: ['user'] });
    expect(openChatSession).toHaveBeenLastCalledWith({ cwd: app, settingSources: ['user'] });
    trust.trust(app);
    backend.run(opts);
    expect(run).toHaveBeenLastCalledWith(opts);
  });

  it('marks every folder up to the root untrusted to Codex, and drops its docs and skill list', () => {
    const app = dir('app');
    const [docs, skills, projects] = codexUntrustedConfig(app);
    expect(docs).toBe('project_doc_max_bytes=0');
    expect(skills).toBe('skills.include_instructions=false');
    expect(projects).toContain(`"${app}"={trust_level="untrusted"}`);
    expect(projects).toContain(`"${root}"={trust_level="untrusted"}`);
    expect(projects).toContain('"/"={trust_level="untrusted"}');
  });
});
