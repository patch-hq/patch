import { SetupFailure } from './failure.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bringUpLocal, type LocalDeps } from './setup-local.js';

function deps(over: Partial<LocalDeps> = {}) {
  const calls: string[] = [];
  const saved: unknown[] = [];
  const d: LocalDeps = {
    freePort: async () => 40123,
    startServer: async ({ port }) => {
      calls.push(`start:${port}`);
      return {
        origin: 'http://127.0.0.1:50999',
        address: `http://127.0.0.1:${port}`,
        stop: async () => undefined,
      };
    },
    localSecret: async () => 'local-secret-value',
    call: async (origin, path, body, auth) => {
      const bearer = 'bearer' in auth ? auth.bearer : undefined;
      calls.push(`${path}${bearer ? ' (authed)' : ''}`);
      if (path === '/api/auth/account') {
        assert.deepEqual(auth, { localSecret: 'local-secret-value' });
        assert.equal((body as { clientType: string }).clientType, 'surface-desktop');
        return { status: 200, json: { credential: 'cred.jwt.value' } };
      }
      assert.equal(origin, 'http://127.0.0.1:50999');
      assert.equal(bearer, 'cred.jwt.value');
      return { status: 200, json: { nonce: 'hostCode0123456789hostCode0123456789' } };
    },
    hostInstalled: async () => false,
    installHost: async (origin, code) => {
      calls.push(`install:${origin}:${code}`);
      return { ok: true, exitCode: 0, output: '' };
    },
    save: (s) => void saved.push(s),
    recover: () => null,
    progress: (m) => void calls.push(`say:${m}`),
    label: 'Tom’s Mac',
    deviceId: 'machine-hash',
    ...over,
  };
  return { d, calls, saved };
}

test('a first run starts the server, makes the account, remembers it, then sets up the host', async () => {
  const { d, calls, saved } = deps();
  const up = await bringUpLocal(null, d);
  assert.deepEqual(up.saved, {
    connection: { mode: 'local', port: 40123 },
    credential: 'cred.jwt.value',
  });
  assert.deepEqual(saved, [up.saved]);
  assert.deepEqual(
    calls.filter((c) => !c.startsWith('say:')),
    [
      'start:40123',
      '/api/auth/account',
      '/api/auth/daemon/pair/start (authed)',
      'install:http://127.0.0.1:40123:hostCode0123456789hostCode0123456789',
    ],
  );
  assert.deepEqual(
    calls.filter((c) => c.startsWith('say:')),
    ['say:server', 'say:account', 'say:host', 'say:connect'],
    'it tells the page each step as it starts',
  );
});

test('the connection is saved BEFORE the host is installed, so a failed install can be retried', async () => {
  const order: string[] = [];
  const { d } = deps({
    save: () => void order.push('save'),
    installHost: async () => {
      order.push('install');
      return { ok: false, exitCode: 1, output: 'curl: (7) Failed to connect' };
    },
  });
  // In words for the person; the installer's own output waits behind Details.
  await assert.rejects(bringUpLocal(null, d), (e: Error) => {
    assert.ok(e instanceof SetupFailure);
    assert.equal(e.message, 'Patch couldn’t finish setting up this computer. Try again.');
    assert.match(
      String(e.detail),
      /Installing the host failed \(1\):\ncurl: \(7\) Failed to connect/,
    );
    return true;
  });
  assert.deepEqual(order, ['save', 'install']);
});

test('a retry after a saved connection reuses the port and the account', async () => {
  const { d, calls } = deps({ freePort: async () => assert.fail('must not choose a new port') });
  const up = await bringUpLocal(
    { connection: { mode: 'local', port: 40123 }, credential: 'cred.jwt.value' },
    d,
  );
  assert.equal(up.saved.credential, 'cred.jwt.value');
  assert.ok(!calls.includes('/api/auth/account'));
});

test('does not install a host that is already there', async () => {
  const { d, calls } = deps({ hostInstalled: async () => true });
  await bringUpLocal(null, d);
  assert.ok(!calls.some((c) => c.startsWith('install:')));
  assert.ok(!calls.some((c) => c.startsWith('/api/auth/daemon')));
});

test('an account that already exists but is not ours is reported with what to do', async () => {
  const { d } = deps({
    call: async () => ({ status: 409, json: { error: 'account already bootstrapped' } }),
  });
  await assert.rejects(bringUpLocal(null, d), /already has an account.*start over/s);
});

test('a refusal from the server is reported in its own words', async () => {
  const { d } = deps({ call: async () => ({ status: 500, json: { error: 'disk full' } }) });
  await assert.rejects(bringUpLocal(null, d), /disk full/);
});

test('a host code that does not come is an error', async () => {
  let n = 0;
  const { d } = deps({
    call: async () =>
      n++ === 0 ? { status: 200, json: { credential: 'c.j.t' } } : { status: 200, json: {} },
  });
  await assert.rejects(bringUpLocal(null, d), (e: Error) => {
    assert.ok(e instanceof SetupFailure);
    assert.doesNotMatch(e.message, /pairing code/);
    assert.match(String(e.detail), /no pairing code/);
    return true;
  });
});

test('stops the server it started if setting up fails, so the next try finds the port free', async () => {
  let stopped = false;
  const { d } = deps({
    startServer: async ({ port }) => ({
      origin: 'http://127.0.0.1:50999',
      address: `http://127.0.0.1:${port}`,
      stop: async () => void (stopped = true),
    }),
    call: async () => ({ status: 500, json: { error: 'boom' } }),
  });
  await assert.rejects(bringUpLocal(null, d), /boom/);
  assert.equal(stopped, true);
});

test('choosing "on this Mac" again after a switch picks the account up instead of asking for a second', async () => {
  const { d, calls } = deps({
    freePort: async () => assert.fail('must not choose a new port'),
    recover: () => ({ connection: { mode: 'local', port: 40123 }, credential: 'cred.jwt.value' }),
  });
  const up = await bringUpLocal(null, d);
  assert.equal(up.saved.credential, 'cred.jwt.value');
  assert.ok(!calls.includes('/api/auth/account'));
});

test('a computer signed out of its own server still opens it, to sign in there', async () => {
  const { d, calls } = deps();
  const existing = { connection: { mode: 'local', port: 40123 }, credential: null } as const;
  const up = await bringUpLocal(existing, d);
  assert.deepEqual(up.saved, existing);
  assert.ok(!calls.some((c) => c.startsWith('/api/') || c.startsWith('install:')));
});

test("the account's device is named with the name the person chose, not the app/host label", async () => {
  const labels: unknown[] = [];
  const { d } = deps({
    call: async (_origin, path, body) => {
      if (path === '/api/auth/account') {
        labels.push((body as { label: string }).label);
        return { status: 200, json: { credential: 'c' } };
      }
      return { status: 200, json: { nonce: 'n' } };
    },
  });
  await bringUpLocal(null, d, 'MacBook');
  assert.deepEqual(labels, ['MacBook']);
});
