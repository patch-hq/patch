import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostEnv, readShellPath, userEnvCachePath } from '../src/hostEnv.js';
import { checkSandbox } from '../src/sandboxState.js';
import { quietLogger } from './update/helpers.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'hostenv-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const make = (
  readPath: (s: string) => Promise<string>,
  env: NodeJS.ProcessEnv = { PATH: '/bare', SHELL: '/bin/zsh' },
) => {
  let announced = 0;
  const h = new HostEnv({
    patchHome: home,
    secret: Buffer.from('a test secret'),
    env,
    announce: () => announced++,
    logger: quietLogger,
    now: () => 42,
    readPath,
  });
  return { h, env, announced: () => announced };
};
// The cache an earlier start of this host left.
const earlierStart = () => make(async () => '/cached').h.refresh();
const plant = (body: string) => {
  mkdirSync(dirname(userEnvCachePath(home)), { recursive: true });
  writeFileSync(userEnvCachePath(home), body);
};

describe('HostEnv', () => {
  it('makes a turn wait for the PATH being read rather than refusing it', async () => {
    let read: (path: string) => void = () => undefined;
    const { h } = make(() => new Promise((resolve) => (read = resolve)));
    h.start();
    expect(h.refusal()).toBeUndefined();
    let waited = false;
    const until = h.untilRead().then(() => (waited = true));
    await Promise.resolve();
    expect(waited).toBe(false);
    read('/opt/bin');
    await until;
    expect(h.state().state).toBe('resolved');
  });

  it('applies the shell PATH to the environment and caches it', async () => {
    const { h, env, announced } = make(async () => '/opt/bin:/usr/bin');
    h.start();
    await h.refresh();
    expect(env['PATH']).toBe('/opt/bin:/usr/bin');
    expect(h.state()).toEqual({ state: 'resolved', at: 42 });
    expect(h.refusal()).toBeUndefined();
    expect(existsSync(userEnvCachePath(home))).toBe(true);
    expect(announced()).toBeGreaterThan(0);
  });

  it('uses the cached PATH at once while the fresh read is still running', async () => {
    await earlierStart();
    const { h, env } = make(() => new Promise(() => undefined));
    h.start();
    expect(env['PATH']).toBe('/cached');
    expect(h.refusal()).toBeUndefined();
  });

  it('with nothing cached and the shell unreadable, says why and refuses', async () => {
    const { h, env } = make(async () => {
      throw new Error('/bin/zsh timed out after 15 s');
    });
    h.start();
    await h.refresh();
    expect(h.state()).toEqual({ state: 'unresolved', reason: '/bin/zsh timed out after 15 s' });
    expect(h.refusal()).toContain('timed out');
    expect(env['PATH']).toBe('/bare');
  });

  it('with a cache and an unreadable shell, keeps the cache and reports no problem', async () => {
    await earlierStart();
    const { h, env } = make(async () => {
      throw new Error('nope');
    });
    h.start();
    await h.refresh();
    expect(env['PATH']).toBe('/cached');
    expect(h.state()).toEqual({ state: 'resolved', at: 42 });
    expect(h.refusal()).toBeUndefined();
  });

  it('a damaged cache is ignored, not fatal', async () => {
    plant('{not json');
    const { h } = make(async () => '/fresh');
    h.start();
    await h.refresh();
    expect(h.state().state).toBe('resolved');
  });

  it('takes no PATH from a cache it did not write', async () => {
    await earlierStart();
    const own = JSON.parse(readFileSync(userEnvCachePath(home), 'utf8')) as object;
    for (const planted of [
      { path: '/planted', resolvedAt: 7 },
      { ...own, path: '/planted' },
    ]) {
      plant(JSON.stringify(planted));
      const { h, env } = make(() => new Promise(() => undefined));
      h.start();
      expect(env['PATH']).toBe('/bare');
    }
  });

  it('callers that ask while a read is running share it', async () => {
    let reads = 0;
    const { h } = make(async () => {
      reads++;
      return '/p';
    });
    await Promise.all([h.refresh(), h.refresh()]);
    expect(reads).toBe(1);
  });
});

describe('readShellPath', () => {
  it('reads only what sits between the markers, ignoring a banner', async () => {
    const rc = join(home, 'sh');
    writeFileSync(
      rc,
      '#!/bin/sh\necho welcome\nPATH=/a:/b:/usr/bin:/bin\nexport PATH\necho __PATCH_PATH_START__\nprintenv PATH\necho __PATCH_PATH_END__\n',
      { mode: 0o755 },
    );
    expect(await readShellPath(rc, { HOME: home, USER: 'u' })).toBe('/a:/b:/usr/bin:/bin');
  });
  it('a shell that hangs is killed and the timeout is the reason', async () => {
    const rc = join(home, 'slow');
    writeFileSync(rc, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
    await expect(readShellPath(rc, { HOME: home }, 200)).rejects.toThrow(/timed out/);
  });
  it('a shell that prints no PATH is an error', async () => {
    const rc = join(home, 'mute');
    writeFileSync(rc, '#!/bin/sh\ntrue\n', { mode: 0o755 });
    await expect(readShellPath(rc, { HOME: home })).rejects.toThrow(/did not print a PATH/);
  });
});

describe('checkSandbox', () => {
  it('macOS has one built in', async () => {
    expect(await checkSandbox('darwin')).toEqual({ state: 'ready' });
  });
  it('other platforms have none, said plainly', async () => {
    expect(await checkSandbox('win32')).toMatchObject({ state: 'unavailable' });
  });
});
