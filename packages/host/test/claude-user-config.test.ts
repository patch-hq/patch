// What a chat's process is given of the user's own Claude config: links to it, or for a restricted one a copy
// (spec/08 § Outside content).

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyUserConfigInto, linkUserConfigIntoChatDir } from '../src/claudeUserConfig.js';
import { hostOpts } from '../src/providers/claude/options.js';
import type { SdkRunOptions } from '../src/sdkBackend.js';

afterEach(() => vi.unstubAllEnvs());

const isLink = (path: string): boolean => lstatSync(path).isSymbolicLink();

const mk = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cfg-')));
  const real = join(root, 'real');
  const dir = join(root, 'chats', 'c1', 'claude');
  const write = (path: string, text: string, mode = 0o644): string => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text, { mode });
    return path;
  };
  write(join(real, 'settings.json'), '{"a":1}');
  write(join(real, 'CLAUDE.md'), 'be kind');
  write(join(real, '.credentials.json'), 'a-sign-in');
  write(join(real, 'skills', 'good-copy', 'SKILL.md'), 'write well');
  write(join(real, 'skills', 'good-copy', 'run.sh'), '#!/bin/sh\necho ran\n', 0o755);
  return { root, real, dir, write };
};

describe('links', () => {
  it('leads a chat’s config dir to the user’s own, making it when it is not there yet', () => {
    const { real, dir } = mk();
    for (let i = 0; i < 2; i++) linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: dir }, real);
    for (const name of ['skills', 'settings.json', '.credentials.json']) {
      expect(realpathSync(join(dir, name))).toBe(join(real, name));
    }
    expect(existsSync(join(dir, 'agents'))).toBe(false);
  });

  it('leaves the real config dir alone', () => {
    const { real } = mk();
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: real }, real);
    expect(isLink(join(real, 'settings.json'))).toBe(false);
  });

  it.each([
    ['an ordinary process has them before it starts', undefined, 'true'],
    ['a restricted one is given none', [], 'false'],
  ])('%s', async (_what, patchHomeOnly, linked) => {
    const { real, dir } = mk();
    mkdirSync(dir, { recursive: true });
    vi.stubEnv('CLAUDE_CONFIG_DIR', real);
    const { spawnClaudeCodeProcess } = hostOpts({ prompt: '', patchHomeOnly } as SdkRunOptions);
    const p = spawnClaudeCodeProcess({
      command: process.execPath,
      args: [
        '-e',
        "console.log(require('fs').existsSync(process.env.CLAUDE_CONFIG_DIR+'/skills/good-copy'))",
      ],
      env: { ...process.env, CLAUDE_CONFIG_DIR: dir },
      signal: new AbortController().signal,
    });
    const out = await new Promise((res) => p.stdout.once('data', (d) => res(String(d).trim())));
    expect(out).toBe(linked);
  });
});

describe('a copy', () => {
  it('has the same settings, instructions and working scripts, and what is written there stays there', async () => {
    const { real, dir } = mk();
    await copyUserConfigInto(dir, real);
    const skill = join('skills', 'good-copy');
    const files = ['settings.json', 'CLAUDE.md', join(skill, 'SKILL.md'), join(skill, 'run.sh')];
    for (const file of files) {
      const before = readFileSync(join(real, file), 'utf8');
      expect(readFileSync(join(dir, file), 'utf8')).toBe(before);
    }
    expect(execFileSync(join(dir, skill, 'run.sh'), { encoding: 'utf8' })).toBe('ran\n');

    for (const file of files) appendFileSync(join(dir, file), 'planted');
    mkdirSync(join(dir, 'skills', 'planted'));
    for (const file of files) expect(readFileSync(join(real, file), 'utf8')).not.toMatch('planted');
    expect(readdirSync(join(real, 'skills'))).toEqual(['good-copy']);
  });

  it('holds no sign-in', async () => {
    const { real, dir } = mk();
    await copyUserConfigInto(dir, real);
    expect(readdirSync(dir).sort()).toEqual(['CLAUDE.md', 'settings.json', 'skills']);
  });

  it('keeps a link inside a skill, and copies what any other leads to', async () => {
    const { root, real, dir, write } = mk();
    const elsewhere = join(root, 'elsewhere');
    write(join(elsewhere, 'SKILL.md'), 'kept elsewhere');
    symlinkSync('SKILL.md', join(elsewhere, 'same.md'));
    symlinkSync(elsewhere, join(elsewhere, 'itself'));
    symlinkSync(join(real, 'skills'), join(elsewhere, 'back'));
    symlinkSync(elsewhere, join(real, 'skills', 'linked'));
    symlinkSync(join(real, 'skills', 'good-copy'), join(real, 'skills', 'other-name'));
    symlinkSync(join(root, 'gone'), join(real, 'skills', 'dangling'));
    await copyUserConfigInto(dir, real);

    const skills = join(dir, 'skills');
    expect(readdirSync(skills).sort()).toEqual(['good-copy', 'linked', 'other-name']);
    for (const name of ['linked', 'other-name']) expect(isLink(join(skills, name))).toBe(false);
    expect(readdirSync(join(skills, 'linked')).sort()).toEqual(['SKILL.md', 'same.md']);
    appendFileSync(join(skills, 'linked', 'same.md'), ' planted');
    expect(readFileSync(join(skills, 'linked', 'SKILL.md'), 'utf8')).toMatch('planted');
    expect(readFileSync(join(elsewhere, 'SKILL.md'), 'utf8')).toBe('kept elsewhere');
  });

  it('has the plugins that are installed, noted where the copy is', async () => {
    const { root, real, dir, write } = mk();
    const at = join('plugins', 'cache', 'market', 'tidy', '1.0.0');
    write(join(real, at, 'plugin.json'), '{}');
    // Claude Code notes the path it went by, which may be through another chat's link.
    const other = join(root, 'chats', 'other', 'claude');
    linkUserConfigIntoChatDir({ CLAUDE_CONFIG_DIR: other }, real);
    const note = {
      version: 2,
      plugins: { tidy: [{ installPath: join(other, at), scope: 'user' }] },
    };
    write(join(real, 'plugins', 'installed_plugins.json'), JSON.stringify(note));
    await copyUserConfigInto(dir, real);

    const noted = JSON.parse(readFileSync(join(dir, 'plugins', 'installed_plugins.json'), 'utf8'));
    expect(noted).toEqual({
      version: 2,
      plugins: { tidy: [{ installPath: join(dir, at), scope: 'user' }] },
    });
    expect(existsSync(join(dir, at, 'plugin.json'))).toBe(true);
  });

  it('has only the listing of each marketplace, and no note leads out of it', async () => {
    const { real, dir, write } = mk();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const listed = join('.claude-plugin', 'marketplace.json');
    const market = (name: string) => join(real, 'plugins', 'marketplaces', name);
    write(join(market('git'), listed), '{"plugins":[{"name":"tidy","source":"./tidy"}]}');
    write(join(market('git'), 'tidy', 'plugin.json'), '{}');
    write(market('web'), '{"plugins":[]}');
    write(join(market('torn'), listed), '{"plug');
    const note = (name: string, source: object) => ({ source, installLocation: market(name) });
    const git = { source: 'github', repo: 'a/b' };
    const known = {
      gone: note('gone', git),
      torn: note('torn', git),
      git: note('git', git),
      web: note('web', { source: 'url', url: 'https://example.com/m.json' }),
    };
    write(join(real, 'plugins', 'known_marketplaces.json'), JSON.stringify(known));
    // Installed once, and no longer there.
    const uncached = { tidy: [{ installPath: join(real, 'plugins', 'cache', 'tidy') }] };
    write(join(real, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: uncached }));
    await copyUserConfigInto(dir, real);

    const copies = join(dir, 'plugins', 'marketplaces');
    expect(readdirSync(copies, { recursive: true }).sort()).toEqual([
      'git',
      join('git', '.claude-plugin'),
      join('git', listed),
      'web',
    ]);
    const noted = readFileSync(join(dir, 'plugins', 'known_marketplaces.json'), 'utf8');
    expect(JSON.parse(noted)).toEqual({
      git: { ...known.git, installLocation: join(copies, 'git') },
      web: { ...known.web, installLocation: join(copies, 'web') },
    });
    const installed = readFileSync(join(dir, 'plugins', 'installed_plugins.json'), 'utf8');
    for (const text of [noted, installed]) expect(text).not.toMatch(real);
    expect(said.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching('without the marketplace gone: .*ENOENT'),
      expect.stringMatching('without the marketplace torn: SyntaxError'),
    ]);
    said.mockRestore();
  });

  it('has the plugins of a marketplace that is a folder here, which are loaded from that folder', async () => {
    const { real, dir, write } = mk();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mine = join(real, 'mine');
    const plugins = [
      { name: 'dotted', source: './plugins/dotted' },
      { name: 'bare', source: 'bare' },
      { name: 'above', source: './../skills' },
      { name: 'remote', source: { source: 'github', repo: 'a/b' } },
    ];
    const listing = { metadata: { pluginRoot: './plugins' }, plugins };
    write(join(mine, '.claude-plugin', 'marketplace.json'), JSON.stringify(listing));
    for (const name of ['dotted', 'bare']) write(join(mine, 'plugins', name, 'plugin.json'), '{}');
    write(join(mine, 'unlisted'), 'x');
    const source = { source: 'directory', path: mine };
    const known = { mine: { source, installLocation: mine } };
    write(join(real, 'plugins', 'known_marketplaces.json'), JSON.stringify(known));
    const settings = { model: 'm', extraKnownMarketplaces: { mine: { source } } };
    write(join(real, 'settings.json'), JSON.stringify(settings));
    await copyUserConfigInto(dir, real);

    const copy = join(dir, 'plugins', 'marketplaces', 'mine');
    expect(readdirSync(copy).sort()).toEqual(['.claude-plugin', 'plugins']);
    expect(readdirSync(join(copy, 'plugins')).sort()).toEqual(['bare', 'dotted']);
    expect(said.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringMatching('without the plugin above: .*outside'),
    ]);
    said.mockRestore();
    // Claude Code puts the settings' source back in the note where the two differ.
    const here = { source: 'directory', path: copy };
    const read = (...at: string[]) => JSON.parse(readFileSync(join(dir, ...at), 'utf8')) as unknown;
    expect(read('plugins', 'known_marketplaces.json')).toEqual({
      mine: { source: here, installLocation: copy },
    });
    expect(read('settings.json')).toEqual({
      model: 'm',
      extraKnownMarketplaces: { mine: { source: here } },
    });
    expect(JSON.parse(readFileSync(join(real, 'settings.json'), 'utf8'))).toEqual(settings);
  });
});
