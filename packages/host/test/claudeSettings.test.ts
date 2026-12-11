// Unit coverage for claudeSettings.ts: settings.json read and written, a skill's
// frontmatter, and the folder an encoded project name stands for.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claudeHomeFromProjectsRoot,
  InvalidSettingsJsonError,
  parseFrontmatterFields,
  readClaudeSettingsJson,
  resolveProjectDir,
  writeClaudeSettingsJson,
} from '../src/claudeSettings.js';

/** Claude Code's own project-directory naming: every non-alphanumeric → `-`. */
function encodeProject(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, '-');
}

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), 'patch-claude-settings-'));
}

describe('claudeHomeFromProjectsRoot', () => {
  it('is the parent of the projects root, matching where Claude Code puts settings.json', () => {
    expect(claudeHomeFromProjectsRoot('/home/tom/.claude/projects')).toBe('/home/tom/.claude');
  });
});

describe('readClaudeSettingsJson / writeClaudeSettingsJson', () => {
  it('reads empty string when the host has no settings.json yet', () => {
    const home = makeRoot();
    try {
      expect(readClaudeSettingsJson(home)).toBe('');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('round-trips valid JSON and refuses invalid JSON without touching the file on disk', () => {
    const home = makeRoot();
    try {
      writeClaudeSettingsJson(home, '{"model":"opus"}');
      expect(readClaudeSettingsJson(home)).toBe('{"model":"opus"}');

      expect(() => writeClaudeSettingsJson(home, '{not json')).toThrow(InvalidSettingsJsonError);
      // Valid JSON that is not an object is no settings.json either.
      expect(() => writeClaudeSettingsJson(home, '[1]')).toThrow(/must be a JSON object/);
      expect(() => writeClaudeSettingsJson(home, 'null')).toThrow(InvalidSettingsJsonError);
      // NO FALLBACK: a refused write must leave the last-good file in place.
      expect(readClaudeSettingsJson(home)).toBe('{"model":"opus"}');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('accepts an empty string as "no settings"', () => {
    const home = makeRoot();
    try {
      writeClaudeSettingsJson(home, '{"model":"opus"}');
      writeClaudeSettingsJson(home, '');
      expect(readClaudeSettingsJson(home)).toBe('');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('resolveProjectDir', () => {
  it('backtracks out of a folder that matches a prefix but leads nowhere', () => {
    const disk = realpathSync(mkdtempSync(join(tmpdir(), 'patch-resolve-')));
    try {
      // `<disk>/a/b-c` would read the same encoded, but only `<disk>/a-b/c`
      // exists; `<disk>/a` is a decoy with an unrelated child.
      mkdirSync(join(disk, 'a', 'x'), { recursive: true });
      mkdirSync(join(disk, 'a-b', 'c'), { recursive: true });
      expect(resolveProjectDir(encodeProject(join(disk, 'a-b', 'c')))).toBe(join(disk, 'a-b', 'c'));
    } finally {
      rmSync(disk, { recursive: true, force: true });
    }
  });

  it('reads dots and underscores both ways, since older Claude Code builds kept them', () => {
    const disk = realpathSync(mkdtempSync(join(tmpdir(), 'patch-resolve-')));
    try {
      const folder = join(disk, '.hidden', 'snake_case');
      mkdirSync(folder, { recursive: true });
      expect(resolveProjectDir(encodeProject(folder))).toBe(folder);
      expect(resolveProjectDir(folder.replace(/\//g, '-'))).toBe(folder);
    } finally {
      rmSync(disk, { recursive: true, force: true });
    }
  });

  it('is undefined for a folder that does not exist, and for a name that is not a path', () => {
    const disk = realpathSync(mkdtempSync(join(tmpdir(), 'patch-resolve-')));
    try {
      expect(resolveProjectDir(encodeProject(join(disk, 'nope')))).toBeUndefined();
      expect(resolveProjectDir('proj-a')).toBeUndefined();
      expect(resolveProjectDir('-')).toBe('/');
    } finally {
      rmSync(disk, { recursive: true, force: true });
    }
  });
});

describe('frontmatter edge shapes', () => {
  it('reads a CRLF file (a SKILL.md written on Windows)', () => {
    const text = '---\r\nname: x\r\ndescription: d\r\ntype: user\r\n---\r\n\r\nBody.\r\n';
    expect(parseFrontmatterFields(text)).toEqual({ name: 'x', description: 'd', type: 'user' });
  });

  it('an empty frontmatter block ends at its own closing ---, not at a later one in the body', () => {
    expect(parseFrontmatterFields('---\n---\nname: not-a-field\n---\n')).toEqual({});
  });

  it('folds wrapped and block-scalar values into one line', () => {
    const text =
      '---\nname: x\ndescription:\n  Step 2 of the\n  build pipeline.\nnote: >-\n  a\n  b\nlast: y\n---\n';
    expect(parseFrontmatterFields(text)).toEqual({
      name: 'x',
      description: 'Step 2 of the build pipeline.',
      note: 'a b',
      last: 'y',
    });
  });
});
