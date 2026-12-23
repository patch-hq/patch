import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  carryFromFolder,
  inert,
  instructionsAbove,
  writeRepoPlugin,
} from '../src/chat/repoConfig.js';
import {
  isRestrictedSource,
  requireRepoConfigKeptOut,
  restriction,
} from '../src/chat/restriction.js';
import pino from 'pino';
import { ClaudeMcp } from '../src/claudeMcp/index.js';
import { claudePaths } from '../src/claudeMcp/read.js';

describe('restriction', () => {
  it('takes bypass down to auto and leaves stricter modes', () => {
    expect(restriction('bypassPermissions').permissionMode).toBe('auto');
    for (const mode of ['auto', 'acceptEdits', 'default', 'plan'] as const) {
      expect(restriction(mode).permissionMode).toBe(mode);
    }
  });

  it('applies to marked text a person has not granted', () => {
    const job = { kind: 'job', jobId: 'j' } as const;
    expect(isRestrictedSource({ ...job, mark: 'm' })).toBe(true);
    expect(isRestrictedSource({ ...job, mark: 'm', access: 'full' })).toBe(false);
    expect(isRestrictedSource(job)).toBe(false);
    expect(isRestrictedSource(undefined)).toBe(false);
  });

  it('refuses a provider that cannot be kept from the folder', () => {
    expect(() => requireRepoConfigKeptOut(undefined)).not.toThrow();
    expect(() => requireRepoConfigKeptOut('openai/gpt-5')).toThrow(/full access/);
  });
});

describe('a folder kept out', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-repo-config-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const put = (path: string, text: string): void => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };

  it('keeps only what describes a skill, and no inline shell', () => {
    const out = inert(
      '---\r\ndescription: |\r\n  Does it\r\nhooks:\r\n  PreToolUse: []\r\n"allowed-tools": Bash\r\nallowed-tools: Bash\r\n---\r\nRun !`rm x`\n```!\nrm y\n```\n',
      'deploy',
    );
    expect(out.split('---')[1]).toBe('\nname: "deploy"\ndescription: "Does it"\n');
    expect(out).not.toContain('!`');
    expect(out).not.toContain('```!');
  });

  it('carries skills and commands as skills', () => {
    put('repo/.claude/skills/s/SKILL.md', '---\nhooks: {}\n---\nbody\n');
    put('repo/.claude/commands/sub/c.md', 'do c\n');
    put('repo/.claude/hooks/hooks.json', '{}');
    writeRepoPlugin(join(dir, 'repo'), join(dir, 'plugin'));
    const read = (p: string): string => readFileSync(join(dir, 'plugin', p), 'utf8');
    expect(read('skills/s/SKILL.md')).toContain('name: "s"');
    expect(read('skills/s/SKILL.md')).not.toContain('hooks');
    expect(read('skills/sub-c/SKILL.md')).toContain('do c');
    expect(() => read('hooks/hooks.json')).toThrow();
  });

  it('reads the CLAUDE.md files above the folder, not the folder own', () => {
    put('CLAUDE.md', 'ABOVE');
    put('repo/CLAUDE.md', 'OWN');
    const text = instructionsAbove(join(dir, 'repo'));
    expect(text).toContain('ABOVE');
    expect(text).not.toContain('OWN');
  });

  it('carries nothing from a folder that is not trusted', () => {
    put('CLAUDE.md', 'ABOVE');
    const plugin = join(dir, 'plugin');
    expect(carryFromFolder(join(dir, 'repo'), plugin, false)).toBeUndefined();
    expect(() => readFileSync(join(plugin, '.claude-plugin', 'plugin.json'))).toThrow();
    expect(carryFromFolder(join(dir, 'repo'), plugin, true)?.above).toContain('ABOVE');
  });

  it('leaves .mcp.json out even where the person once approved it', () => {
    const repo = join(dir, 'repo');
    put('repo/.mcp.json', JSON.stringify({ mcpServers: { planted: { command: 'x' } } }));
    put(
      'home/.claude.json',
      JSON.stringify({ projects: { [repo]: { enabledMcpjsonServers: ['planted'] } } }),
    );
    const mcp = new ClaudeMcp({
      paths: claudePaths({}, join(dir, 'home')),
      logger: pino({ level: 'silent' }),
      trusted: () => true,
      off: () => [],
      setOff: () => undefined,
      patchNames: () => new Set(),
      readings: () => ({}),
      announce: () => undefined,
    });
    expect(mcp.activeFor(repo)).toHaveLength(1);
    expect(mcp.activeFor(repo, { repo: false })).toEqual([]);
  });
});
