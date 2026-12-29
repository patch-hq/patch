import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const roots: string[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('a runner whose turn folder disappears while it winds down', () => {
  it('exits instead of hanging when it cannot write its exit file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'runner-gone-'));
    roots.push(root);
    const dir = join(root, 'turn');
    mkdirSync(dir);
    const runner = spawn(
      process.execPath,
      ['--import', tsx, resolve(here, '../src/bin/turn-runner.ts'), dir],
      { stdio: ['pipe', 'ignore', 'ignore'] },
    );
    const exited = new Promise<number | null>((resolveExit) => runner.on('exit', resolveExit));
    runner.stdin.end(
      JSON.stringify({
        command: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 1500)'],
        cwd: root,
        env: { PATH: process.env['PATH'] },
        hostKey: 'k',
      }),
    );
    for (let i = 0; i < 200 && !existsSync(join(dir, 'runner.json')); i++)
      await new Promise((r) => setTimeout(r, 25));
    expect(existsSync(join(dir, 'runner.json'))).toBe(true);
    // The folder goes while the child is still running; its exit then has nowhere to be recorded.
    rmSync(dir, { recursive: true, force: true });
    const outcome = await Promise.race([
      exited,
      new Promise<'hung'>((r) => setTimeout(() => r('hung'), 15_000)),
    ]);
    if (outcome === 'hung') runner.kill('SIGKILL');
    expect(outcome).not.toBe('hung');
  }, 30_000);
});
