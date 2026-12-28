import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readUserFiles } from '../../src/context/files.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ctx-files-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('auto memory', () => {
  it('is read from the folder the chat remembers in, and from nowhere when it does not', () => {
    const memoryDir = join(root, 'memory');
    mkdirSync(memoryDir);
    writeFileSync(join(memoryDir, 'MEMORY.md'), 'this chat memory');
    const read = (dir: string | undefined): string[] =>
      readUserFiles({
        configDir: root,
        memoryDir: dir,
        cwd: root,
        projectFolder: undefined,
        home: root,
      })
        .files.filter((f) => f.origin === 'auto memory')
        .map((f) => f.path);
    expect(read(memoryDir)).toEqual([join(memoryDir, 'MEMORY.md')]);
    expect(read(undefined)).toEqual([]);
  });
});
