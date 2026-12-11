import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXIT } from '../../src/installer/exitCodes.js';
import { failureOf, runInstaller, type InstallerExit } from '../../src/update/apply.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'apply-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const script = (body: string) => {
  const p = join(dir, 'install');
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
};
const run = (body: string, timeoutMs?: number) => {
  const pids: number[] = [];
  return runInstaller({
    cmd: script(body),
    args: [],
    env: { PATH: process.env.PATH },
    logPath: join(dir, 'logs', 'self-update.log'),
    timeoutMs,
    onSpawn: (p) => pids.push(p),
  }).then((exit) => ({ exit, pids }));
};

describe('runInstaller', () => {
  it('reports the exit code, what it said, and the pid it ran as', async () => {
    const { exit, pids } = await run('echo "patch install: no room"; exit 74');
    expect(exit).toMatchObject({
      code: EXIT.disk,
      timedOut: false,
      output: 'patch install: no room',
    });
    expect(pids).toHaveLength(1);
  });
  it('only returns what this run printed, not the log from earlier ones', async () => {
    await run('echo first');
    expect((await run('echo second')).exit.output).toBe('second');
  });
  it('kills an installer that overruns, including what it started', async () => {
    const { exit } = await run('sleep 30 & wait', 200);
    expect(exit.timedOut).toBe(true);
  });
  it('rejects when the program cannot be started', async () => {
    await expect(
      runInstaller({
        cmd: join(dir, 'missing'),
        args: [],
        env: {},
        logPath: join(dir, 'l'),
        onSpawn: () => {},
      }),
    ).rejects.toThrow();
  });
});

describe('failureOf', () => {
  const exit = (code: number | null, output = '', timedOut = false): InstallerExit => ({
    code,
    signal: null,
    timedOut,
    output,
  });
  it.each([
    [EXIT.target, 'target'],
    [EXIT.selfcheck, 'selfcheck'],
    [EXIT.disk, 'disk'],
    [EXIT.service, 'service'],
    [EXIT.notRunning, 'service'],
    [EXIT.failed, 'installer'],
    [null, 'installer'],
  ])('exit %s is %s', (code, want) => {
    expect(failureOf(exit(code, 'patch install: because'), 'tok-123').code).toBe(want);
  });
  it('a timeout is a timeout whatever the code', () => {
    expect(failureOf(exit(null, '', true), 'tok-123')).toMatchObject({ code: 'timeout' });
  });
  it("quotes the installer's last complaint without its prefix", () => {
    expect(
      failureOf(exit(1, 'noise\npatch install: bad thing\nmore noise'), 'tok-123').message,
    ).toBe('bad thing');
  });
  it('never carries the token', () => {
    expect(
      failureOf(exit(1, 'GET https://x/?token=sekret failed'), 'sekret').message,
    ).not.toContain('sekret');
  });
  it('says so when the installer printed nothing', () => {
    expect(failureOf(exit(1), 'tok-123').message).toBe('the installer printed nothing');
  });
});
