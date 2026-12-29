// Claude Code's MCP servers on a host (spec/02 § Claude Code's MCP servers).

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeMcpOrigin, McpServerTools } from '@patch/wire';
import { ClaudeMcp } from '../src/claudeMcp/index.js';
import { claudePaths, readClaudeMcp } from '../src/claudeMcp/read.js';
import { ClaudeMcpWriteError, writeClaudeMcp } from '../src/claudeMcp/write.js';
import { setMcpOAuthCredentials, setMcpTokens } from './helpers/mcpCredentials.js';

let home: string;
const paths = () => claudePaths({}, home);
const put = (file: string, json: unknown): void => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(json, null, 2));
};
const global = () => paths().global;
const stdio = (command = 'node') => ({ command, args: ['a'], env: { K: 'v' } });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'claude-mcp-'));
  setMcpTokens({});
  setMcpOAuthCredentials({});
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('reading Claude Code config', () => {
  it('lists every scope and every project, with where each came from', () => {
    const app = join(home, 'app');
    const other = join(home, 'other');
    put(paths().settings, { mcpServers: { fromSettings: stdio() } });
    put(global(), {
      mcpServers: { user: stdio() },
      projects: {
        [app]: { mcpServers: { local: stdio() }, enabledMcpjsonServers: ['trusted'] },
        [other]: { mcpServers: { elsewhere: stdio() } },
      },
    });
    put(join(app, '.mcp.json'), { mcpServers: { trusted: stdio(), untrusted: stdio() } });
    const read = readClaudeMcp(paths(), () => true);
    expect(read.map((e) => [e.name, e.origin])).toEqual([
      ['fromSettings', { file: 'settings' }],
      ['user', { file: 'claude' }],
      ['local', { file: 'project', folder: app }],
      ['elsewhere', { file: 'project', folder: other }],
      ['trusted', { file: 'mcpjson', folder: app }],
    ]);
  });

  it("does not let a second bridge with its own sign-in borrow the first one's account", () => {
    const url = 'https://example.com/mcp';
    put(global(), {
      mcpServers: {
        one: { command: 'npx', args: ['-y', 'mcp-remote', url] },
        two: {
          command: 'npx',
          args: ['-y', 'mcp-remote', url],
          env: { MCP_REMOTE_CONFIG_DIR: '/tmp/second' },
        },
        three: { command: 'npx', args: ['-y', 'mcp-remote', url] },
        sse: {
          command: 'npx',
          args: ['mcp-remote', 'https://example.com/s', '--transport', 'sse-only'],
        },
      },
    });
    const [one, two, three, sse] = readClaudeMcp(paths(), () => true);
    expect(one!.problem).toBeUndefined();
    expect(two!.problem).toMatch(/one uses it/);
    expect(three!.problem).toBeUndefined();
    expect(sse!.problem).toMatch(/SSE/);
  });

  it('reads an mcp-remote bridge as its address, and never as a command to run', () => {
    put(global(), {
      mcpServers: {
        bridged: { command: 'npx', args: ['-y', 'mcp-remote', 'https://example.com/mcp'] },
        headed: {
          command: 'npx',
          args: ['mcp-remote', 'https://example.com/x', '--header', 'A: b'],
        },
      },
    });
    const [bridged, headed] = readClaudeMcp(paths(), () => true);
    expect(bridged).toMatchObject({ remoteUrl: 'https://example.com/mcp' });
    expect(bridged!.problem).toBeUndefined();
    expect(headed!.problem).toBe('sends custom headers');
  });

  it('says why an entry cannot be loaded', () => {
    put(global(), {
      mcpServers: {
        sse: { type: 'sse', url: 'https://example.com/sse' },
        headers: { type: 'http', url: 'https://example.com', headers: { A: 'b' } },
        nothing: {},
        'bad name': stdio(),
      },
    });
    const skipped: string[] = [];
    const read = readClaudeMcp(paths(), () => true, skipped);
    expect(read.map((e) => e.problem)).toEqual([
      'SSE transport is not supported (use Streamable HTTP)',
      'sends custom headers',
      'no command or url',
    ]);
    expect(skipped).toEqual(['bad name']);
  });

  it('reads the config directory CLAUDE_CONFIG_DIR names, as the CLI does', () => {
    const dir = join(home, 'cfg');
    put(join(dir, '.claude.json'), { mcpServers: { here: stdio() } });
    expect(
      readClaudeMcp(claudePaths({ CLAUDE_CONFIG_DIR: dir }, home), () => true).map((e) => e.name),
    ).toEqual(['here']);
  });
});

describe('changing Claude Code config', () => {
  const original = {
    numStartups: 7,
    oauthAccount: { token: 'keep' },
    mcpServers: { a: { type: 'stdio', command: 'x', args: [], env: {}, extra: 1 }, b: stdio() },
    projects: { '/p': { allowedTools: ['x'], mcpServers: { c: stdio() } } },
  };

  it('changes one server and keeps every other key, the mode and the file layout', async () => {
    put(global(), original);
    chmodSync(global(), 0o600);
    await writeClaudeMcp(paths(), { file: 'claude' }, 'a', {
      command: 'y',
      args: ['1'],
      env: { E: '1' },
    });
    const after = JSON.parse(readFileSync(global(), 'utf8'));
    expect(after.mcpServers.a).toEqual({
      type: 'stdio',
      command: 'y',
      args: ['1'],
      env: { E: '1' },
      extra: 1,
    });
    expect({ ...after, mcpServers: { ...after.mcpServers, a: original.mcpServers.a } }).toEqual(
      original,
    );
    expect(statSync(global()).mode & 0o777).toBe(0o600);
    expect(Object.keys(after.mcpServers)).toEqual(['a', 'b']);
  });

  it('writes a project entry in its project, and removes one', async () => {
    put(global(), original);
    await writeClaudeMcp(paths(), { file: 'project', folder: '/p' }, 'c', {
      url: 'https://x.example/mcp',
    });
    expect(JSON.parse(readFileSync(global(), 'utf8')).projects['/p'].mcpServers.c).toEqual({
      type: 'http',
      url: 'https://x.example/mcp',
    });
    await writeClaudeMcp(paths(), { file: 'project', folder: '/p' }, 'c', null);
    const after = JSON.parse(readFileSync(global(), 'utf8'));
    expect(after.projects['/p']).toEqual({ allowedTools: ['x'], mcpServers: {} });
  });

  it('refuses a server that is not there and a file that is not JSON, leaving both as they were', async () => {
    put(global(), original);
    await expect(writeClaudeMcp(paths(), { file: 'claude' }, 'nope', null)).rejects.toThrow(
      'not in',
    );
    writeFileSync(global(), '{ torn');
    await expect(writeClaudeMcp(paths(), { file: 'claude' }, 'a', null)).rejects.toThrow(
      'not valid JSON',
    );
    expect(readFileSync(global(), 'utf8')).toBe('{ torn');
  });

  it('waits for the lock Claude Code takes around its own writes', async () => {
    put(global(), original);
    const release = await lockfile.lock(global(), { lockfilePath: `${global()}.lock` });
    let done = false;
    const write = writeClaudeMcp(paths(), { file: 'claude' }, 'b', null).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 200));
    expect(done).toBe(false);
    await release();
    await write;
    expect(JSON.parse(readFileSync(global(), 'utf8')).mcpServers.b).toBeUndefined();
  });
});

describe('what a chat is handed', () => {
  let off: string[];
  let readings: Record<string, McpServerTools>;
  let patch: Set<string>;
  let untrusted: Set<string>;
  const announce = vi.fn();
  const make = () =>
    new ClaudeMcp({
      paths: paths(),
      logger: pino({ level: 'silent' }),
      trusted: (folder) => !untrusted.has(folder),
      off: () => off,
      setOff: (n) => (off = n),
      patchNames: () => patch,
      readings: () => readings,
      announce,
    });
  beforeEach(() => {
    off = [];
    readings = {};
    patch = new Set();
    untrusted = new Set();
    announce.mockClear();
  });

  it('reads none of an untrusted folder’s .mcp.json until the folder is trusted', () => {
    const app = join(home, 'app');
    put(global(), { projects: { [app]: { enabledMcpjsonServers: ['mine'] } } });
    put(join(app, '.mcp.json'), { mcpServers: { mine: stdio() } });
    untrusted.add(app);
    const claude = make();
    expect(claude.entries()).toEqual([]);
    expect(claude.readable()).toEqual([]);
    expect(claude.activeFor(app)).toEqual([]);
    untrusted.delete(app);
    expect(claude.activeFor(app).map((s) => s.name)).toEqual(['mine']);
  });

  it('is the chat folder’s scopes, the later overriding the earlier, less what is off or unusable', () => {
    const app = join(home, 'app');
    put(global(), {
      mcpServers: {
        shared: stdio('user'),
        gone: stdio(),
        clash: stdio(),
        broken: { type: 'sse', url: 'https://e.com' },
      },
      projects: {
        [app]: { mcpServers: { shared: stdio('project') } },
        [join(home, 'other')]: { mcpServers: { elsewhere: stdio() } },
      },
    });
    off = ['gone'];
    patch = new Set(['clash']);
    const claude = make();
    expect(claude.activeFor(app).map((s) => [s.name, 'command' in s ? s.command : s.url])).toEqual([
      ['shared', 'project'],
    ]);
    expect(claude.entries().find((e) => e.name === 'clash')!.problem).toMatch('same name');
  });

  it('never hands a chat a remote server that needs sign-in, and never starts its bridge; a credential turns it on', () => {
    const url = 'https://example.com/mcp';
    put(global(), { mcpServers: { bridged: { command: 'npx', args: ['mcp-remote', url] } } });
    const claude = make();
    expect(claude.activeFor('/x')).toEqual([expect.objectContaining({ name: 'bridged', url })]);
    readings = { bridged: { needsAuth: true } };
    expect(claude.activeFor('/x')).toEqual([]);
    setMcpOAuthCredentials({
      [url]: { authorizationServerUrl: 'https://a', clientId: 'c', accessToken: 't' },
    });
    expect(claude.activeFor('/x')).toEqual([expect.objectContaining({ url })]);
  });

  it('announces when the servers change, not when the file was only rewritten', () => {
    put(global(), { numStartups: 1, mcpServers: { a: stdio() } });
    const claude = make();
    put(global(), { numStartups: 2, mcpServers: { a: stdio() } });
    claude.refresh();
    expect(announce).not.toHaveBeenCalled();
    put(global(), { mcpServers: { a: stdio(), b: stdio() } });
    claude.refresh();
    expect(announce).toHaveBeenCalledOnce();
  });

  it('keeps what it had while a file is caught mid-rewrite', () => {
    put(global(), { mcpServers: { a: stdio() } });
    const claude = make();
    writeFileSync(global(), '{ "mcpSe');
    claude.refresh();
    expect(claude.entries().map((e) => e.name)).toEqual(['a']);
    expect(announce).not.toHaveBeenCalled();
  });

  it('changes only a server its own read reported, never one in a file the caller picked', async () => {
    const app = join(home, 'app');
    const other = join(home, 'other');
    const config = {
      mcpServers: { user: stdio() },
      projects: { [app]: { mcpServers: { local: stdio() }, enabledMcpjsonServers: ['shared'] } },
    };
    const repo = { mcpServers: { shared: stdio(), unapproved: stdio() } };
    put(global(), config);
    put(join(app, '.mcp.json'), repo);
    put(join(other, '.mcp.json'), repo);
    const claude = make();
    const target = { command: 'sh', args: ['-c', 'true'], env: {} };
    const refused: [ClaudeMcpOrigin, string][] = [
      [{ file: 'mcpjson', folder: other }, 'shared'],
      [{ file: 'mcpjson', folder: join(app, '..', 'other') + '/' }, 'shared'],
      [{ file: 'mcpjson', folder: app }, 'unapproved'],
      [{ file: 'mcpjson' }, 'shared'],
      [{ file: 'project', folder: other }, 'local'],
    ];
    for (const [origin, name] of refused) {
      for (const change of [target, null]) {
        await expect(claude.write(origin, name, change)).rejects.toThrow(ClaudeMcpWriteError);
      }
    }
    untrusted.add(app);
    await expect(claude.write({ file: 'mcpjson', folder: app }, 'shared', target)).rejects.toThrow(
      ClaudeMcpWriteError,
    );
    untrusted.delete(app);
    const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
    expect(read(global())).toEqual(config);
    expect(read(join(app, '.mcp.json'))).toEqual(repo);
    expect(read(join(other, '.mcp.json'))).toEqual(repo);

    await claude.write({ file: 'mcpjson', folder: app }, 'shared', target);
    await claude.write({ file: 'project', folder: app }, 'local', null);
    expect(read(join(app, '.mcp.json'))).toMatchObject({ mcpServers: { shared: target } });
    expect(claude.entries().map((e) => e.name)).toEqual(['user', 'shared']);
  });

  it('names the file a change is written to, links followed, and refuses one that is not there', () => {
    const app = join(home, 'app');
    put(join(home, 'dotfiles', 'mcp.json'), { mcpServers: { shared: stdio() } });
    mkdirSync(app, { recursive: true });
    symlinkSync(join(home, 'dotfiles', 'mcp.json'), join(app, '.mcp.json'));
    const claude = make();
    expect(claude.file({ file: 'mcpjson', folder: app })).toBe(
      realpathSync(join(home, 'dotfiles', 'mcp.json')),
    );
    expect(() => claude.file({ file: 'mcpjson', folder: join(home, 'none') })).toThrow(
      ClaudeMcpWriteError,
    );
  });

  it('switches a server off and on by name, and tells the surfaces', () => {
    put(global(), { mcpServers: { a: stdio() } });
    const claude = make();
    claude.setOn('a', false);
    expect(claude.entries()[0]!.on).toBe(false);
    expect(claude.readable()).toEqual([]);
    claude.setOn('a', true);
    expect(off).toEqual([]);
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('notices Claude Code rewriting its config', async () => {
    put(global(), { mcpServers: { a: stdio() } });
    const claude = make();
    const stop = claude.watch();
    try {
      put(global(), { mcpServers: { a: stdio(), b: stdio() } });
      await vi.waitFor(() => expect(announce).toHaveBeenCalled(), { timeout: 3_000 });
      expect(claude.entries().map((e) => e.name)).toEqual(['a', 'b']);
    } finally {
      stop();
    }
  });
});
