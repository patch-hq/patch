import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBackend, serveCheck } from './check';
import type { CheckBackend } from './check-backend';
import { createIpcRegistry } from './ipc-registry';

type Fn = (e: unknown, ...a: unknown[]) => unknown;

function served(backend: CheckBackend) {
  const handlers = new Map<string, Fn>();
  const ipcMain = {
    handle: (c: string, f: Fn) => void handlers.set(c, f),
    on: () => {},
    removeHandler: () => {},
    removeListener: () => {},
  };
  const ipc = createIpcRegistry(ipcMain as never, () => {});
  const sender: { mainFrame?: object } = {};
  ipc.admit(sender, 'app', 'https://patch.test/');
  serveCheck(ipc, backend);
  const call = (channel: string, url: string, ...args: unknown[]) => {
    const frame = { url };
    sender.mainFrame = frame;
    return handlers.get(channel)!({ sender, senderFrame: frame }, ...args);
  };
  return { call };
}

const MESSAGE = 'patch-check 1\nx';

test('both channels are the app window’s alone', async () => {
  const seen: string[] = [];
  const s = served({
    kind: 'p256',
    status: async () => 'ready',
    sign: async (m) => (seen.push(m), 'cancelled'),
  });
  assert.throws(
    () => s.call('patch:check:sign', 'https://evil.example/', MESSAGE, 'x'),
    /not the app window/,
  );
  assert.throws(() => s.call('patch:check:status', 'https://evil.example/'), /not the app window/);
  assert.deepEqual(seen, []);
});

test('the page’s text is checked before the key sees it', async () => {
  const seen: Array<[string, string]> = [];
  const s = served({
    kind: 'ed25519',
    status: async () => 'ready',
    sign: async (m, w) => (seen.push([m, w]), 'cancelled'),
  });
  const own = 'https://patch.test/chat';
  await assert.rejects(
    async () => s.call('patch:check:sign', own, 'patch-renew\nx\n1', 'Approve'),
    /check message/,
  );
  await assert.rejects(async () => s.call('patch:check:sign', own, MESSAGE, '   '), /title/);
  assert.deepEqual(seen, []);
  assert.equal(await s.call('patch:check:sign', own, MESSAGE, 'Approve\nit'), 'cancelled');
  assert.deepEqual(seen, [[MESSAGE, 'Approve it']]);
  assert.equal(await s.call('patch:check:status', own), 'ready');
});

test('a second check while one is open is refused, and the next one works', async () => {
  let release: (v: 'cancelled') => void = () => {};
  let n = 0;
  const s = served({
    kind: 'p256',
    status: async () => 'ready',
    sign: () => (n++ === 0 ? new Promise((r) => (release = r)) : Promise.resolve('cancelled')),
  });
  const own = 'https://patch.test/';
  const first = s.call('patch:check:sign', own, MESSAGE, 't') as Promise<unknown>;
  await assert.rejects(async () => s.call('patch:check:sign', own, MESSAGE, 't'), /already open/);
  release('cancelled');
  assert.equal(await first, 'cancelled');
  assert.equal(await s.call('patch:check:sign', own, MESSAGE, 't'), 'cancelled');
});

test('a failure ends the open check, so the next can start', async () => {
  let n = 0;
  const s = served({
    kind: 'p256',
    status: async () => 'ready',
    sign: async () => {
      if (n++ === 0) throw new Error('window failed');
      return 'cancelled';
    },
  });
  const own = 'https://patch.test/';
  await assert.rejects(
    s.call('patch:check:sign', own, MESSAGE, 't') as Promise<unknown>,
    /window failed/,
  );
  assert.equal(await s.call('patch:check:sign', own, MESSAGE, 't'), 'cancelled');
});

test('a platform with no check says so, and never signs', async () => {
  const none = checkBackend({
    platform: 'win32',
    userData: '/nowhere',
    helper: () => '/nowhere',
    deviceKey: () => ({ publicKey: 'p', sign: () => 's' }),
  });
  assert.equal(await none.status(), 'unsupported');
  await assert.rejects(none.sign(MESSAGE, 't'), /not available/);
});

test('each platform’s key kind is the one the spec gives it', () => {
  const env = {
    userData: '/nowhere',
    helper: () => '/nowhere',
    deviceKey: () => ({ publicKey: 'p', sign: () => 's' }),
  };
  assert.equal(checkBackend({ ...env, platform: 'darwin' }).kind, 'p256');
  assert.equal(checkBackend({ ...env, platform: 'linux' }).kind, 'ed25519');
});
