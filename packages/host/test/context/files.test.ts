import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeProjectDir, readUserFiles } from '../../src/context/files.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ctx-files-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('auto memory', () => {
  it('is read from the chat’s own config dir, not the real one', () => {
    const cwd = join(root, 'work');
    const real = join(root, 'real');
    const chat = join(root, 'chat', 'claude');
    mkdirSync(cwd, { recursive: true });
    for (const [dir, text] of [
      [real, 'real home memory'],
      [chat, 'this chat memory'],
    ] as const) {
      const memory = join(dir, 'projects', encodeProjectDir(cwd), 'memory');
      mkdirSync(memory, { recursive: true });
      writeFileSync(join(memory, 'MEMORY.md'), text);
    }
    const { files } = readUserFiles({
      configDir: real,
      chatConfigDir: chat,
      cwd,
      projectFolder: cwd,
      home: root,
    });
    const paths = files.filter((f) => f.origin === 'auto memory').map((f) => f.path);
    expect(paths).toEqual([join(chat, 'projects', encodeProjectDir(cwd), 'memory', 'MEMORY.md')]);
  });
});
