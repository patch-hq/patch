import { test } from 'node:test';
import assert from 'node:assert/strict';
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
