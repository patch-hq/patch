// The headless host's own X display (src/virtualDisplay.ts). Any local user who can open it can
// watch and drive the signed-in browser, so it must refuse a client without the host's cookie, and
// must never hand the browser a display somebody else started.
//
// The first half runs a stand-in `Xvfb` from PATH, so it runs anywhere; the second runs
// the real one, on Linux.

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { BrowserManager } from '../src/browser.js';
import {
  startVirtualDisplay,
  xauthorityEntry,
  type VirtualDisplay,
} from '../src/virtualDisplay.js';

let home: string;
let runDir: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-display-'));
  runDir = join(home, 'run');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe('starting the virtual display', () => {
  let bin: string;
  let socketDir: string;
  let up: VirtualDisplay | undefined;

  beforeEach(() => {
    bin = join(home, 'bin');
    socketDir = join(home, 'sockets');
    mkdirSync(bin);
    mkdirSync(socketDir);
    vi.stubEnv('PATH', `${bin}:${process.env['PATH']}`);
  });
  afterEach(() => {
    up?.process.kill('SIGKILL');
    up = undefined;
  });

  function program(name: string, body: string): void {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const start = (timeoutMs = 5000): Promise<VirtualDisplay> =>
    startVirtualDisplay({ runDir, socketDir, timeoutMs });

  it('asks Xvfb for a cookie-only display on a number of its own choosing', async () => {
    program('Xvfb', `echo "$*" > "${home}/args"; echo 7 >&3; exec sleep 60`);
    up = await start();
    const auth = join(runDir, 'browser.xauth');
    expect(up.env).toEqual({ DISPLAY: ':7', XAUTHORITY: auth });
    expect(readFileSync(join(home, 'args'), 'utf8').trim()).toBe(
      `-displayfd 3 -auth ${auth} -screen 0 1280x800x24 -nolisten tcp`,
    );
    expect(statSync(auth).mode & 0o777).toBe(0o600);
    expect(statSync(runDir).mode & 0o777).toBe(0o700);
  });

  it('makes a new cookie every start', async () => {
    program('Xvfb', 'echo 7 >&3; exec sleep 60');
    const auth = join(runDir, 'browser.xauth');
    up = await start();
    const first = readFileSync(auth);
    up.process.kill('SIGKILL');
    up = await start();
    const second = readFileSync(auth);
    expect(first).toHaveLength(xauthorityEntry(Buffer.alloc(16)).length);
    expect(second.equals(first)).toBe(false);
  });

  it('fails when Xvfb exits before it is ready, with what it said', async () => {
    program('Xvfb', 'echo "Cannot establish any listening sockets" >&2; exit 1');
    await expect(start()).rejects.toThrow(
      /Xvfb exited \(1\) before it was ready: Cannot establish any listening sockets/,
    );
  });

  it('fails, and stops Xvfb, when it never becomes ready', async () => {
    program('Xvfb', `echo $$ > "${home}/pid"; exec sleep 60`);
    await expect(start(2000)).rejects.toThrow('Xvfb was not ready within 2000 ms');
    const pid = Number(readFileSync(join(home, 'pid'), 'utf8'));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow('ESRCH'));
  });

  it('refuses a socket folder other users can replace sockets in', async () => {
    program('Xvfb', 'echo 7 >&3; exec sleep 60');
    chmodSync(socketDir, 0o777);
    await expect(start()).rejects.toThrow('is not safe to open a display in');
    chmodSync(socketDir, 0o1777);
    up = await start();
  });
});

const realXvfb = process.platform === 'linux' && spawnSync('which', ['Xvfb']).status === 0;

describe.skipIf(!realXvfb)('the agent browser on a headless Linux host', () => {
  let manager: BrowserManager | undefined;
  afterEach(async () => {
    await manager?.dispose();
    manager = undefined;
  });

  const opens = (env: Record<string, string | undefined>): boolean =>
    spawnSync('xdpyinfo', [], { env: { PATH: process.env['PATH'], ...env } }).status === 0;

  /** Opens both profiles at once against a stand-in Chromium; what each was launched with. */
  async function launchedWith(): Promise<Array<Record<string, string>>> {
    vi.stubEnv('DISPLAY', undefined);
    const envs: Array<Record<string, string>> = [];
    const page = {
      goto: async () => {
        throw new Error('no page');
      },
      close: async () => undefined,
    };
    const context = {
      addInitScript: async () => undefined,
      route: async () => undefined,
      on: () => undefined,
      newPage: async () => page,
      close: async () => undefined,
    };
    const launch = (o: { env: Record<string, string> }): void => void envs.push(o.env);
    manager = new BrowserManager({
      root: join(home, 'browser'),
      runDir,
      logger: pino({ level: 'silent' }),
      loadPlaywright: async () =>
        ({
          chromium: {
            executablePath: () => process.execPath,
            launchPersistentContext: async (_dir: string, o: { env: Record<string, string> }) => {
              launch(o);
              return context;
            },
            launch: async (o: { env: Record<string, string> }) => {
              launch(o);
              return {
                on: () => undefined,
                newContext: async () => context,
                close: async () => {},
              };
            },
          },
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        }) as any,
    });
    await Promise.allSettled([
      manager.open({ url: 'http://a.invalid/' }),
      manager.open({ url: 'http://b.invalid/', profile: 'logged-out' }),
    ]);
    return envs;
  }

  it('refuses a local client that does not hold the cookie', async () => {
    const [env] = await launchedWith();
    expect(opens({ DISPLAY: env!['DISPLAY'], XAUTHORITY: env!['XAUTHORITY'] })).toBe(true);
    expect(opens({ DISPLAY: env!['DISPLAY'], XAUTHORITY: '/dev/null' })).toBe(false);
    const wrong = join(home, 'wrong.xauth');
    writeFileSync(wrong, xauthorityEntry(Buffer.alloc(16, 1)));
    expect(opens({ DISPLAY: env!['DISPLAY'], XAUTHORITY: wrong })).toBe(false);
  });

  it('names the package to install when Xvfb is missing', async () => {
    vi.stubEnv('DISPLAY', undefined);
    vi.stubEnv('PATH', home);
    manager = new BrowserManager({
      root: home,
      runDir,
      logger: pino({ level: 'silent' }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      loadPlaywright: async () => ({ chromium: { executablePath: () => process.execPath } }) as any,
    });
    await expect(manager.open({ url: 'http://a.invalid/' })).rejects.toMatchObject({
      code: 'browser_not_installed',
      message: expect.stringContaining('apt install xvfb'),
    });
  });

  it('opens one display for both profiles', async () => {
    const [a, b] = await launchedWith();
    expect(a!['DISPLAY']).toMatch(/^:\d+$/);
    expect(b!['DISPLAY']).toBe(a!['DISPLAY']);
  });
});
