import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installerRunning, shipItLabel } from './shipit';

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
