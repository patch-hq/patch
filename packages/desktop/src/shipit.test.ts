import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installerBusy, installerRunning, shipItLabel } from './shipit';

const LISTING = (pid: string): string => `{
\t"Label" = "dev.patchhq.app.ShipIt";
\t"OnDemand" = true;
${pid}\t"LastExitStatus" = 0;
}`;

test('the installer is the launchd job named after the bundle id', () => {
  assert.equal(shipItLabel('dev.patchhq.app'), 'dev.patchhq.app.ShipIt');
});

test('a listed PID means the installer is running', () => {
  const run = (): string => LISTING('\t"PID" = 4242;\n');
  assert.equal(installerRunning('dev.patchhq.app.ShipIt', run), true);
});

test('a job with no PID is idle', () => {
  assert.equal(
    installerRunning('dev.patchhq.app.ShipIt', () => LISTING('')),
    false,
  );
});

test('no such job (never updated) is not running', () => {
  assert.equal(
    installerRunning('dev.patchhq.app.ShipIt', () => null),
    false,
  );
});

test('the job that is asked about is the one launchctl is given', () => {
  const asked: string[][] = [];
  installerRunning('x.ShipIt', (_cmd, args) => (asked.push(args), null));
  assert.deepEqual(asked, [['list', 'x.ShipIt']]);
});

test('an installer that is gone after the pause was only relaunching us', () => {
  const answers = [LISTING('\t"PID" = 1;\n'), LISTING('')];
  const paused: number[] = [];
  const busy = installerBusy(
    'x.ShipIt',
    () => answers.shift() ?? null,
    (ms) => paused.push(ms),
  );
  assert.equal(busy, false);
  assert.equal(paused.length, 1);
});

test('an installer still there after the pause is mid-install', () => {
  const running = (): string => LISTING('\t"PID" = 1;\n');
  assert.equal(
    installerBusy('x.ShipIt', running, () => undefined),
    true,
  );
});

test('an idle installer is not waited for', () => {
  const paused: number[] = [];
  assert.equal(
    installerBusy(
      'x.ShipIt',
      () => LISTING(''),
      (ms) => paused.push(ms),
    ),
    false,
  );
  assert.deepEqual(paused, []);
});

test('the helper script is valid shell and the window script compiles', () => {
  const src = readFileSync(join(__dirname, 'shipit.ts'), 'utf8');
  const script = /const UPDATING_SCRIPT = `([\s\S]*?)`;/.exec(src)?.[1];
  assert.ok(script);
  const check = spawnSync('/bin/sh', ['-n', '-c', script], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  if (process.platform === 'darwin') {
    const js = /const WINDOW_JS = `([\s\S]*?)`;/.exec(src)?.[1];
    assert.ok(js);
    const dir = mkdtempSync(join(tmpdir(), 'window-js-'));
    try {
      const compiled = spawnSync(
        '/usr/bin/osacompile',
        ['-l', 'JavaScript', '-o', join(dir, 'w.scpt'), '-e', js],
        { encoding: 'utf8' },
      );
      assert.equal(compiled.status, 0, compiled.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
