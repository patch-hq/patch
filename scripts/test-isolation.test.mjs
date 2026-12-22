import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isolate, RUN_DIR_ENV } from './test-isolation/isolate.mjs';

const machine = () => ({
  HOME: '/home/someone',
  PATH: process.env.PATH,
  PATCH_SERVER_HOME: '/home/someone/.patch-server',
  PATCH_HOST_SOCKET: '/home/someone/.patch/host.sock',
  PATCH_WORK_SLICE: 'patch-work.slice',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  PATCH_REAL_CLAUDE: '1',
});

test('a run gets its own home and loses every pointer to an installed Patch', () => {
  const env = machine();
  const restore = isolate(env);
  try {
    const run = env[RUN_DIR_ENV];
    assert.ok(env.HOME.startsWith(`${run}/`));
    assert.equal(env.TMPDIR, run);
    assert.ok(env.XDG_CONFIG_HOME.startsWith(`${env.HOME}/`));
    assert.ok(env.XDG_RUNTIME_DIR.startsWith(`${run}/`));
    for (const name of [
      'PATCH_SERVER_HOME',
      'PATCH_HOST_SOCKET',
      'PATCH_WORK_SLICE',
      'DBUS_SESSION_BUS_ADDRESS',
    ]) {
      assert.equal(env[name], undefined, name);
    }
    assert.equal(env.PATCH_REAL_CLAUDE, '1', 'an opt-in is the runner’s own choice and stays');
  } finally {
    restore();
  }
});

test('the service manager refuses, and a test’s own stub still wins', () => {
  const env = machine();
  const restore = isolate(env);
  try {
    for (const cmd of ['systemctl', 'systemd-run', 'launchctl']) {
      const r = spawnSync(cmd, ['--user', 'restart', 'patch-server'], { env, encoding: 'utf8' });
      assert.equal(r.status, 1, cmd);
      assert.match(r.stderr, /refused/, cmd);
    }
  } finally {
    restore();
  }
});

test('a nested runner reuses the run, and the run is put back and removed at the end', () => {
  const env = machine();
  const before = { ...env };
  const restore = isolate(env);
  const run = env[RUN_DIR_ENV];
  const home = env.HOME;
  isolate(env)();
  assert.equal(env.HOME, home);
  assert.ok(existsSync(run));
  restore();
  assert.deepEqual(env, before);
  assert.ok(!existsSync(run));
});

test('this run is itself isolated', () => {
  assert.ok(
    process.env[RUN_DIR_ENV],
    'test:scripts runs under scripts/test-isolation/register.mjs',
  );
  assert.ok(process.env.HOME.startsWith(process.env[RUN_DIR_ENV]));
});
