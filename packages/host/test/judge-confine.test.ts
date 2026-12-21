// The goal judge may read only inside the chat's folder; the PreToolUse hook is what holds that.

import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { confineReadsHooks, readsInside } from '../src/providers/claude/permissions.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-confine-')));
const folder = join(root, 'work');
const outside = join(root, 'secret');
mkdirSync(join(folder, 'sub'), { recursive: true });
mkdirSync(outside);
writeFileSync(join(folder, 'a.txt'), 'a');
writeFileSync(join(outside, 's.txt'), 's');
symlinkSync(outside, join(folder, 'link'));
symlinkSync(join(outside, 's.txt'), join(folder, 'file-link'));

const denied = async (tool: string, input: Record<string, unknown>): Promise<boolean> => {
  const [matcher] = confineReadsHooks(folder);
  expect(new RegExp(matcher!.matcher!).test(tool)).toBe(true);
  const out = await matcher!.hooks[0]!({ tool_name: tool, tool_input: input } as never, undefined, {
    signal: new AbortController().signal,
  });
  return (
    (out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
      ?.permissionDecision === 'deny'
  );
};

describe('readsInside', () => {
  it.each([
    ['a file in the folder', join(folder, 'a.txt'), true],
    ['a relative path', 'sub/../a.txt', true],
    ['a file that does not exist yet', join(folder, 'new.txt'), true],
    ['the folder itself', folder, true],
    ['a sibling folder', outside, false],
    ['a parent path', '../secret/s.txt', false],
    ['a symlinked folder that leads out', join(folder, 'link', 's.txt'), false],
    ['a symlinked file that leads out', join(folder, 'file-link'), false],
    ['a folder whose name starts like the root', `${folder}-x/a.txt`, false],
  ])('%s', (_name, target, inside) => {
    expect(readsInside(folder, target)).toBe(inside);
  });
});

describe('the read hook', () => {
  it('lets Read, Grep and Glob through inside the folder', async () => {
    expect(await denied('Read', { file_path: join(folder, 'a.txt') })).toBe(false);
    expect(await denied('Grep', { pattern: 'x', path: join(folder, 'sub') })).toBe(false);
    expect(await denied('Grep', { pattern: 'x' })).toBe(false);
    expect(await denied('Glob', { pattern: '**/*.txt' })).toBe(false);
  });

  it('refuses a read outside, through a symlink, or by a glob that climbs out', async () => {
    expect(await denied('Read', { file_path: join(outside, 's.txt') })).toBe(true);
    expect(await denied('Read', { file_path: join(folder, 'link', 's.txt') })).toBe(true);
    expect(await denied('Grep', { pattern: 'x', path: outside })).toBe(true);
    expect(await denied('Glob', { pattern: '../secret/*.txt' })).toBe(true);
    expect(await denied('Glob', { pattern: join(outside, '*') })).toBe(true);
  });
});
