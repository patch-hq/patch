import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installerRunning, mustYield, shipItLabel } from './shipit';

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

const RUNNING = (): string => LISTING('\t"PID" = 1;\n');
const IDLE = (): string => LISTING('');

test('a copy opened while the installer runs, still the old version, stands aside', () => {
  assert.equal(mustYield('x.ShipIt', '1.0.0', '1.1.0', RUNNING), true);
});

test('a copy that already runs the staged version is the relaunch, not a visitor', () => {
  assert.equal(mustYield('x.ShipIt', '1.1.0', '1.1.0', RUNNING), false);
  assert.equal(mustYield('x.ShipIt', '1.2.0', '1.1.0', RUNNING), false);
});

test('with nothing known to be staged, a running installer still holds the copy', () => {
  assert.equal(mustYield('x.ShipIt', '1.0.0', null, RUNNING), true);
});

test('an idle installer holds nobody', () => {
  assert.equal(mustYield('x.ShipIt', '1.0.0', '1.1.0', IDLE), false);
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
