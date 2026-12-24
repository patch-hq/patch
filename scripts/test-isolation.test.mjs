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
  PATCH_REAL_CLAUDE: '1',
});

test('a run gets its own home and loses every pointer to an installed Patch', () => {
  const env = machine();
  const restore = isolate(env);
  try {
    const run = env[RUN_DIR_ENV];
    assert.match(env.HOME, /\/test-results\/home-[^/]+$/);
    assert.equal(env.TMPDIR, run);
    assert.ok(env.XDG_CONFIG_HOME.startsWith(`${env.HOME}/`));
    assert.ok(env.XDG_RUNTIME_DIR.startsWith(`${run}/`));
    for (const name of ['PATCH_SERVER_HOME', 'PATCH_HOST_SOCKET', 'PATCH_WORK_SLICE']) {
      assert.equal(env[name], undefined, name);
    }
    assert.equal(env.PATCH_REAL_CLAUDE, '1', 'an opt-in is the runner’s own choice and stays');
    if (process.platform === 'linux') {
      assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, '/home/someone/.cache/ms-playwright');
    }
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
  assert.ok(existsSync(run) && existsSync(home));
  restore();
  assert.deepEqual(env, before);
  assert.ok(!existsSync(run) && !existsSync(home));
});

test('this run is itself isolated', () => {
  assert.ok(
    process.env[RUN_DIR_ENV],
    'test:scripts runs under scripts/test-isolation/register.mjs',
  );
  assert.match(process.env.HOME, /\/test-results\/home-[^/]+$/);
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test(
  'a run cut off outright takes what it started with it, even what left its process group',
  { skip: process.platform !== 'linux' },
  async () => {
    const isolateUrl = new URL('./test-isolation/isolate.mjs', import.meta.url).href;
    // A run that starts a straggler in a session of its own, says its pid, and is then SIGKILLed.
    const script = `
      import { spawn } from 'node:child_process';
      const { isolate } = await import(${JSON.stringify(isolateUrl)});
      isolate();
      const straggler = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      straggler.unref();
      console.log(straggler.pid);
      setInterval(() => {}, 1000);
    `;
    const { spawn } = await import('node:child_process');
    const env = { ...machine() };
    delete env[RUN_DIR_ENV];
    const run = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const pid = await new Promise((resolve) =>
      run.stdout.once('data', (d) => resolve(Number(String(d).trim()))),
    );
    assert.ok(alive(pid));
    run.kill('SIGKILL');
    for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(alive(pid), false, 'the straggler outlived its run');
  },
);
