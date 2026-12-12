import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retireTurn } from '../src/turnDir.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function turnDir(exited: boolean): string {
  const root = mkdtempSync(join(tmpdir(), 'retire-eperm-'));
  roots.push(root);
  const dir = join(root, 'turn');
  mkdirSync(dir);
  writeFileSync(join(dir, 'runner.json'), JSON.stringify({ pid: 999_991, claudePid: 999_992 }));
  if (exited) writeFileSync(join(dir, 'exit.json'), JSON.stringify({ code: 0, signal: null }));
  return dir;
}

/** macOS answers EPERM for a process group whose only members are zombies. */
function groupAnswersEperm(): void {
  vi.spyOn(process, 'kill').mockImplementation((pid: number, signal?: string | number) => {
    if (signal === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    if (pid < 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    return true;
  });
}

describe('retireTurn on macOS', () => {
  it('takes EPERM from the group of a claude that has exited as gone, and removes the folder', () => {
    groupAnswersEperm();
    const dir = turnDir(true);
    retireTurn(dir);
    expect(existsSync(dir)).toBe(false);
  });

  it('does not take EPERM as gone while claude has not exited', () => {
    groupAnswersEperm();
    const dir = turnDir(false);
    expect(() => retireTurn(dir)).toThrow(/EPERM/);
    expect(existsSync(dir)).toBe(true);
  });
});
