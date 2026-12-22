import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { privateDir } from '../src/private-dir.js';

const mode = (path: string): number => statSync(path).mode & 0o777;

describe.skipIf(process.platform === 'win32')('privateDir', () => {
  const root = mkdtempSync(join(tmpdir(), 'patch-private-dir-'));
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('creates the folder and its missing parents for the owner alone', () => {
    privateDir(join(root, 'home', 'data'));
    expect(mode(join(root, 'home'))).toBe(0o700);
    expect(mode(join(root, 'home', 'data'))).toBe(0o700);
  });

  it('tightens a folder that exists looser, without touching what is inside', () => {
    const home = join(root, 'home');
    mkdirSync(join(home, 'chats'), { recursive: true });
    chmodSync(home, 0o755);
    chmodSync(join(home, 'chats'), 0o755);
    privateDir(home);
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, 'chats'))).toBe(0o755);
  });

  it('leaves a folder that is already tighter as it is', () => {
    const home = join(root, 'home');
    mkdirSync(home, { recursive: true });
    chmodSync(home, 0o500);
    privateDir(home);
    expect(mode(home)).toBe(0o500);
    chmodSync(home, 0o700);
  });

  it('refuses a path that is not a folder', () => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'file'), '');
    expect(() => privateDir(join(root, 'file'))).toThrow();
  });
});
