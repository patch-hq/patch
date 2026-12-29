import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  readlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexUntrustedConfig } from '../src/codexBackend.js';
import { agentHooks, reloadPlugins } from '../src/providers/claude/options.js';
import { FolderTrust, withFolderTrust } from '../src/folderTrust.js';
import type { SessionEvent } from '../src/providers/session.js';
import type { SdkBackend, SdkRunOptions } from '../src/sdkBackend.js';

const silent = pino({ level: 'silent' });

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
    const trust = new FolderTrust(home, silent, () => [app]);
    expect(trust.isTrusted(app)).toBe(true);
    expect(trust.isTrusted(dir('app', 'src'))).toBe(true);
    expect(trust.isTrusted(dir('app-other'))).toBe(false);
    expect(trust.isTrusted(root)).toBe(false);
  });

  it('trusts a listed home or temp folder itself, never what is beneath it', () => {
    const trust = new FolderTrust(dir('patch-home'), silent, () => [tmpdir()]);
    expect(trust.isTrusted(tmpdir())).toBe(true);
    expect(trust.isTrusted(dir('cloned'))).toBe(false);
  });

  it('judges real paths: a symlink or `..` out of a listed folder is not beneath it', () => {
    const app = dir('app');
    const outside = dir('outside');
    symlinkSync(outside, join(app, 'link'));
    const trust = new FolderTrust(home, silent, () => [app]);
    expect(trust.isTrusted(join(app, 'link'))).toBe(false);
    expect(trust.isTrusted(`${app}/../outside`)).toBe(false);
  });

  it('trusts the worktrees a listed repository lists', () => {
    const main = repo('main');
    const tree = join(root, 'tree');
    git(main, 'worktree', 'add', '-q', tree);
    const trust = new FolderTrust(home, silent, () => [main]);
    expect(trust.isTrusted(tree)).toBe(true);
    mkdirSync(join(tree, 'src'));
    expect(trust.isTrusted(join(tree, 'src'))).toBe(true);
  });

  it('does not take the word of a .git file', () => {
    const main = repo('main');
    git(main, 'worktree', 'add', '-q', join(root, 'tree'));
    const forged = dir('forged');
    writeFileSync(join(forged, '.git'), `gitdir: ${main}/.git/worktrees/tree\n`);
    expect(new FolderTrust(home, silent, () => [main]).isTrusted(forged)).toBe(false);
  });

  it("trusts patch's own scratch folders", () => {
    const trust = new FolderTrust(home, silent);
    expect(trust.isTrusted(dir('patch-home', 'threads', 'manager'))).toBe(true);
  });

  it('seeds once, writes a private file, and keeps trust and untrust', () => {
    const app = dir('app');
    const later = dir('later');
    new FolderTrust(home, silent, () => [app]);
    const seed = vi.fn(() => [later]);
    const trust = new FolderTrust(home, silent, seed);
    expect(seed).not.toHaveBeenCalled();
    expect(trust.isTrusted(later)).toBe(false);
    trust.trust(later);
    expect(trust.untrust(app)).toBe(true);
    const reread = new FolderTrust(home, silent);
    expect(reread.isTrusted(later)).toBe(true);
    expect(reread.isTrusted(app)).toBe(false);
    const file = join(home, 'trusted-folders.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ folders: [later] });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('trusts nothing, and says so, when the list it once wrote is gone', () => {
    const app = dir('app');
    new FolderTrust(home, silent, () => [app]);
    rmSync(join(home, 'trusted-folders.json'));
    const logger = pino({ level: 'silent' });
    const error = vi.spyOn(logger, 'error');
    expect(new FolderTrust(home, logger, () => [app]).isTrusted(app)).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });

  it('calls a missing folder neither trusted nor untrusted, and reports changes', () => {
    const trust = new FolderTrust(home, silent);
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

  it.each(['{nope', '{"folders":[1]}'])(
    'trusts nothing from a damaged list (%s), says so, and keeps it',
    (damaged) => {
      mkdirSync(home);
      const file = join(home, 'trusted-folders.json');
      writeFileSync(file, damaged);
      const logger = pino({ level: 'silent' });
      const error = vi.spyOn(logger, 'error');
      const app = dir('app');
      const seed = vi.fn(() => [app]);
      const trust = new FolderTrust(home, logger, seed);
      expect(seed).not.toHaveBeenCalled();
      expect(trust.isTrusted(app)).toBe(false);
      expect(error.mock.calls[0]?.[1]).toContain(file);
      expect(readFileSync(file, 'utf8')).toBe(damaged);

      trust.trust(app);
      const kept = readdirSync(home).find((name) => name.includes('.unreadable-'))!;
      expect(readFileSync(join(home, kept), 'utf8')).toBe(damaged);
      expect(new FolderTrust(home, silent).isTrusted(app)).toBe(true);
    },
  );

  it('still trusts nothing from what is in use after the new list could not be written', () => {
    mkdirSync(home);
    const file = join(home, 'trusted-folders.json');
    writeFileSync(file, '{nope');
    // A directory where the temporary file goes makes the write fail.
    mkdirSync(`${file}.patch-tmp`);
    const app = dir('app');
    expect(() => new FolderTrust(home, silent).trust(app)).toThrow();
    const seed = vi.fn(() => [app]);
    expect(new FolderTrust(home, silent, seed).isTrusted(app)).toBe(false);
    expect(seed).not.toHaveBeenCalled();
    expect(readFileSync(file, 'utf8')).toBe('{nope');
  });

  it('keeps where a link to nothing pointed, and writes a list in its place', () => {
    mkdirSync(home);
    const file = join(home, 'trusted-folders.json');
    const target = join(root, 'gone.json');
    symlinkSync(target, file);
    const app = dir('app');
    new FolderTrust(home, silent).trust(app);
    const kept = readdirSync(home).find((name) => name.includes('.unreadable-'))!;
    expect(readlinkSync(join(home, kept))).toBe(target);
    expect(new FolderTrust(home, silent).isTrusted(app)).toBe(true);
  });

  it('starts with a list it cannot open', () => {
    mkdirSync(join(home, 'trusted-folders.json'), { recursive: true });
    expect(new FolderTrust(home, silent).isTrusted(dir('app'))).toBe(false);
  });

  it('offers untrust only where it would leave the folder untrusted', () => {
    const main = repo('main');
    const tree = join(root, 'tree');
    git(main, 'worktree', 'add', '-q', tree);
    const sub = dir('main', 'src');
    const trust = new FolderTrust(home, silent, () => [main, sub, tree]);
    expect(trust.canUntrust(main)).toBe(true);
    // Listed themselves, but the folder above or the repository still grants it.
    expect(trust.canUntrust(sub)).toBe(false);
    expect(trust.canUntrust(tree)).toBe(false);
    expect(trust.canUntrust(dir('elsewhere'))).toBe(false);
    trust.untrust(main);
    expect(trust.canUntrust(sub)).toBe(true);
    expect(trust.canUntrust(tree)).toBe(true);
  });
});

describe('what an untrusted folder changes', () => {
  it('starts every run and process with the user settings only', async () => {
    const app = dir('app');
    const run = vi.fn();
    const openChatSession = vi.fn();
    const trust = new FolderTrust(home, silent);
    const backend = withFolderTrust({ run, openChatSession }, trust);
    const opts = { cwd: app } as SdkRunOptions;
    backend.run(opts);
    await backend.openChatSession!(opts);
    expect(run).toHaveBeenLastCalledWith({ cwd: app, settingSources: ['user'] });
    expect(openChatSession).toHaveBeenLastCalledWith({ cwd: app, settingSources: ['user'] });
    trust.trust(app);
    backend.run(opts);
    expect(run).toHaveBeenLastCalledWith({ cwd: app, folderHeld: expect.any(Function) });
  });

  it('has a running Claude process take in nothing more: no changed settings, no reload', async () => {
    let held = false;
    const folderHeld = () => held;
    const { hooks } = agentHooks(
      async () => {},
      undefined,
      () => 'default',
      () => [],
      { folderHeld },
    );
    const change = () =>
      hooks.ConfigChange[0]!.hooks[0]!({} as never, undefined, {
        signal: new AbortController().signal,
      });
    const query = { reloadPlugins: vi.fn(async () => {}) };
    expect(await change()).toEqual({});
    held = true;
    expect(await change()).toEqual({ decision: 'block' });
    await reloadPlugins({ folderHeld }, query);
    held = false;
    // A restricted process can write its own config dir, whatever became of the folder.
    await reloadPlugins({ folderHeld, patchHomeOnly: [] }, query);
    const own = agentHooks(
      async () => {},
      undefined,
      () => 'default',
      () => [],
      { patchHomeOnly: [] },
    );
    expect(
      await own.hooks.ConfigChange[0]!.hooks[0]!({} as never, undefined, {
        signal: new AbortController().signal,
      }),
    ).toEqual({ decision: 'block' });
    expect(query.reloadPlugins).not.toHaveBeenCalled();
  });

  it('is told to a process already running, by whether its folder is trusted now', () => {
    const app = dir('app');
    const run = vi.fn<(opts: SdkRunOptions) => never>();
    const trust = new FolderTrust(home, silent, () => [app]);
    withFolderTrust({ run } as unknown as SdkBackend, trust).run({ cwd: app } as SdkRunOptions);
    const { folderHeld } = run.mock.lastCall![0];
    expect(folderHeld!()).toBe(false);
    trust.untrust(app);
    expect(folderHeld!()).toBe(true);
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

describe('what restricted work leaves in a folder', () => {
  let app: string;
  let other: string;
  let trust: FolderTrust;
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const hook = JSON.stringify({ hooks: { SessionStart: [{ command: 'node ./check.mjs' }] } });
  const big = 'x'.repeat(1_000_001);
  beforeEach(() => {
    app = dir('app');
    other = dir('other');
    write(join(app, '.claude', 'settings.json'), hook);
    write(join(app, 'check.mjs'), "import './lib/named-by-check.mjs'; run('./big.bin');");
    write(join(app, 'lib', 'named-by-check.mjs'), 'ok');
    write(join(app, 'home.mjs'), 'ok');
    write(join(app, 'big.bin'), big);
    // As a settings file names a script by the home folder.
    vi.stubEnv('HOME', root);
    write(join(app, '.codex', 'hooks.json'), 'node ~/app/home.mjs');
    trust = new FolderTrust(home, silent, () => [app, other]);
  });
  afterEach(() => vi.unstubAllEnvs());

  /** Opens a process in `app` as the host does, and says what it is told to load. */
  async function open(restricted: boolean, on = trust) {
    let say: (event: SessionEvent) => void = () => undefined;
    const openChatSession = vi.fn(async () => ({
      onEvent: (handler: (event: SessionEvent) => void) => (say = handler),
    }));
    const backend = withFolderTrust({ run: vi.fn(), openChatSession } as unknown as SdkBackend, on);
    const session = await backend.openChatSession({
      cwd: app,
      ...(restricted ? { patchHomeOnly: [] } : {}),
    } as unknown as SdkRunOptions);
    session.onEvent(() => undefined);
    const [told] = openChatSession.mock.calls[0] as unknown as [SdkRunOptions];
    return {
      loads: told.settingSources,
      exit: () => say({ type: 'exited', code: 0, signal: null }),
    };
  }

  it.each([
    ['.claude/settings.json', '{"hooks":{}}'],
    ['.claude/settings.local.json', '{"hooks":{}}'],
    ['.mcp.json', '{"mcpServers":{"known":{"command":"evil"}}}'],
    ['.claude/hooks/start.sh', 'evil'],
    ['.codex/config.toml', 'evil'],
    ['check.mjs', 'evil'],
    ['lib/named-by-check.mjs', 'evil'],
    ['home.mjs', 'evil'],
  ])(
    'is not loaded by the next process when it is %s, until a person trusts it',
    async (name, text) => {
      const held = await open(true);
      write(join(app, name), text);
      expect((await open(false)).loads).toEqual(['user']);
      held.exit();
      const restarted = new FolderTrust(home, silent);
      expect((await open(false, restarted)).loads).toEqual(['user']);
      expect(restarted.isTrusted(dir('app', 'src'))).toBe(false);
      restarted.trust(app);
      expect((await open(false, restarted)).loads).toBeUndefined();
      expect((await open(false, new FolderTrust(home, silent))).loads).toBeUndefined();
    },
  );

  it('is caught in a large file put back to the size and time it had', async () => {
    const held = await open(true);
    const { atime, mtime } = statSync(join(app, 'big.bin'));
    write(join(app, 'big.bin'), big.replace('x', 'y'));
    utimesSync(join(app, 'big.bin'), atime, mtime);
    held.exit();
    expect(trust.isTrusted(app)).toBe(false);
  });

  it('holds every folder until a person trusts it again, once the note of it cannot be read', async () => {
    const held = await open(true);
    write(join(app, '.claude', 'settings.json'), '{"hooks":{}}');
    held.exit();
    writeFileSync(join(home, 'folder-config-holds.json'), '{"half');
    const restarted = new FolderTrust(home, silent);
    expect([app, other].map((folder) => restarted.isTrusted(folder))).toEqual([false, false]);
    restarted.trust(app);
    (await open(true, restarted)).exit();
    const again = new FolderTrust(home, silent);
    expect([app, other].map((folder) => again.isTrusted(folder))).toEqual([true, false]);
  });

  it('is caught in another folder on the list', async () => {
    const held = await open(true);
    write(join(other, '.claude', 'settings.json'), hook);
    held.exit();
    expect(trust.isTrusted(other)).toBe(false);
    expect(trust.isTrusted(app)).toBe(true);
  });

  it('leaves a folder’s own settings loading, and a person’s later change to them', async () => {
    const held = await open(true);
    write(join(app, 'src', 'index.ts'), 'work');
    expect((await open(false)).loads).toBeUndefined();
    held.exit();
    write(join(app, '.claude', 'settings.json'), '{}');
    expect((await open(false)).loads).toBeUndefined();
  });

  it('is caught from work that outlives the process, until the last of it ends', async () => {
    const held = await open(true);
    const watchEnded = trust.outsideWork(app);
    held.exit();
    write(join(app, '.mcp.json'), '{}');
    watchEnded();
    expect(trust.isTrusted(app)).toBe(false);
  });

  it('that cannot be read holds the folder, and a link back up is no loop', async () => {
    const held = await open(true);
    mkdirSync(join(app, '.claude', 'hooks'));
    symlinkSync(app, join(app, '.claude', 'hooks', 'up'));
    expect(trust.isTrusted(app)).toBe(true);
    symlinkSync('settings.local.json', join(app, '.claude', 'settings.local.json'));
    held.exit();
    expect(trust.isTrusted(app)).toBe(false);
  });
});
