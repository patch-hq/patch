import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  linuxCheck,
  pkcheckArgs,
  POLICY_FILE,
  POLKIT_ACTION,
  startTimeFrom,
  type Ran,
} from './check-linux';

function linux(opts: { version?: Ran; pkcheck?: Ran; policy?: boolean }) {
  const calls: Array<[string, string[]]> = [];
  const signed: string[] = [];
  const check = linuxCheck({
    run: async (cmd, args) => {
      calls.push([cmd, args]);
      return args[0] === '--version'
        ? (opts.version ?? { code: 0, stderr: '' })
        : (opts.pkcheck ?? { code: 0, stderr: '' });
    },
    policyInstalled: () => opts.policy ?? true,
    self: () => ({ pid: 4242, start: '987654', uid: 1000 }),
    deviceKey: () => ({
      publicKey: 'device-pub',
      sign: (m) => (signed.push(m), `signed(${m})`),
    }),
  });
  return { check, calls, signed };
}

test('the policy file is where the .deb puts it, named for the action', () => {
  assert.equal(POLKIT_ACTION, 'dev.patchhq.app.check');
  assert.equal(POLICY_FILE, '/usr/share/polkit-1/actions/dev.patchhq.app.check.policy');
});

test('pkcheck is asked about this app’s own process, with the window allowed', () => {
  assert.deepEqual(pkcheckArgs(4242, '987654', 1000), [
    '--action-id',
    'dev.patchhq.app.check',
    '--process',
    '4242,987654,1000',
    '--allow-user-interaction',
  ]);
});

test('the start time is field 22 of /proc/<pid>/stat, whatever the program is called', () => {
  const tail = 'S 1 4242 4242 0 -1 4194560 100 0 0 0 5 3 0 0 20 0 12 0 987654 1000 2000';
  assert.equal(startTimeFrom(`4242 (patch) ${tail}`), '987654');
  assert.equal(startTimeFrom(`4242 (a) b (c) ${tail}`), '987654');
  assert.throws(() => startTimeFrom('4242 (patch) S 1'), /start time/);
});

test('status: no pkcheck is unsupported, no policy is no-policy, otherwise ready', async () => {
  assert.equal(
    await linux({ version: { code: 'ENOENT', stderr: '' } }).check.status(),
    'unsupported',
  );
  assert.equal(await linux({ policy: false }).check.status(), 'no-policy');
  const ready = linux({});
  assert.equal(await ready.check.status(), 'ready');
  assert.deepEqual(ready.calls, [['pkcheck', ['--version']]]);
  await assert.rejects(
    linux({ version: { code: 127, stderr: 'broken' } }).check.status(),
    /broken/,
  );
});

test('a passed check signs with the device key, and only then', async () => {
  const l = linux({});
  assert.deepEqual(await l.check.sign('patch-check 1\nx', 'ignored'), {
    signature: 'signed(patch-check 1\nx)',
    publicKey: 'device-pub',
  });
  assert.deepEqual(l.calls[1], ['pkcheck', pkcheckArgs(4242, '987654', 1000)]);
  assert.deepEqual(l.signed, ['patch-check 1\nx']);
});

test('a dismissed window is cancelled and signs nothing', async () => {
  const l = linux({ pkcheck: { code: 3, stderr: 'dismissed' } });
  assert.equal(await l.check.sign('patch-check 1\nx', 't'), 'cancelled');
  assert.deepEqual(l.signed, []);
});

test('every other result is an error in words and signs nothing', async () => {
  for (const [code, words] of [
    [2, /no polkit agent/],
    [1, /not accepted/],
    [126, /pkcheck failed \(126\)/],
    [127, /pkcheck failed \(127\): bus down/],
    [null, /pkcheck failed \(null\)/],
  ] as const) {
    const l = linux({ pkcheck: { code, stderr: code === 127 ? 'bus down' : '' } });
    await assert.rejects(l.check.sign('patch-check 1\nx', 't'), words);
    assert.deepEqual(l.signed, []);
  }
});

test('no policy or no polkit stops before any window', async () => {
  const none = linux({ policy: false });
  await assert.rejects(none.check.sign('patch-check 1\nx', 't'), /\.deb/);
  const bare = linux({ version: { code: 'ENOENT', stderr: '' } });
  await assert.rejects(bare.check.sign('patch-check 1\nx', 't'), /no polkit/);
  for (const l of [none, bare]) {
    assert.equal(l.calls.filter(([, a]) => a[0] === '--action-id').length, 0);
    assert.deepEqual(l.signed, []);
  }
});
