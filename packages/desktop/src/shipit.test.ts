import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UPDATING_SCRIPT, installerRunning, mustYield, shipItLabel } from './shipit';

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

test(
  'the window script compiles',
  { skip: process.platform !== 'darwin' && 'osacompile is macOS only' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'window-js-'));
    try {
      const compiled = spawnSync(
        '/usr/bin/osacompile',
        [
          '-l',
          'JavaScript',
          '-o',
          join(dir, 'w.scpt'),
          join(__dirname, 'update-window', 'window.js'),
        ],
        { encoding: 'utf8' },
      );
      assert.equal(compiled.status, 0, compiled.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

/** Stand-ins for the macOS commands the helper runs; each logs what it was asked. */
const FAKES = {
  osascript: `echo "window $5" >> "$LOG"
case "$5" in
  long-wait) echo "$ANSWER" ;;
  failed) ;;
  *) if grep -q long-wait "$LOG"; then rm -f "$BUSY"; fi
    trap 'exit 0' TERM; while :; do sleep 0.1; done ;;
esac`,
  launchctl: `[ ! -e "$BUSY" ] || echo '"PID" = 1;'`,
  plutil: 'echo "$INSTALLED"',
  open: 'echo "open $*" >> "$LOG"',
  pgrep: 'exit 0',
};

function runHelper(o: { busy: boolean; answer?: string; expected: string; installed: string }) {
  const home = mkdtempSync(join(tmpdir(), 'update-helper-'));
  try {
    const at = (name: string): string => join(home, name);
    for (const dir of ['bin', 'files', 'Library/Caches', 'Library/Logs'])
      mkdirSync(at(dir), { recursive: true });
    for (const [name, body] of Object.entries(FAKES)) {
      writeFileSync(at(`bin/${name}`), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    if (o.busy) writeFileSync(at('busy'), '');
    const args = ['x.ShipIt', '/P.app', '2', '--anyway', '0', o.expected, 'updating', at('files')];
    const run = spawnSync('/bin/sh', ['-c', UPDATING_SCRIPT, 'sh', ...args], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        HOME: home,
        PATH: `${at('bin')}:/usr/bin:/bin`,
        LOG: at('log'),
        BUSY: at('busy'),
        ANSWER: o.answer ?? '',
        INSTALLED: o.installed,
      },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(readdirSync(at('Library/Caches')), [], 'the lock is gone');
    assert.equal(existsSync(at('files')), false, 'the copied window files are gone');
    return readFileSync(at('log'), 'utf8').trim().split('\n');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('an update that installs shows one window, then opens the app', () => {
  assert.deepEqual(runHelper({ busy: false, expected: '2.0.0', installed: '2.0.0' }), [
    'window updating',
    'open /P.app',
  ]);
});

test('an update that did not install says so before opening the app', () => {
  assert.deepEqual(runHelper({ busy: false, expected: '2.0.0', installed: '1.0.0' }), [
    'window updating',
    'window failed',
    'open /P.app',
  ]);
});

test('a long wait can be ended by opening the app anyway', () => {
  assert.deepEqual(
    runHelper({ busy: true, answer: 'open', expected: '2.0.0', installed: '1.0.0' }),
    ['window updating', 'window long-wait', 'open /P.app --args --anyway'],
  );
});

test('a long wait can be kept, and goes back to the first window', () => {
  assert.deepEqual(
    runHelper({ busy: true, answer: 'wait', expected: '2.0.0', installed: '2.0.0' }),
    ['window updating', 'window long-wait', 'window updating', 'open /P.app'],
  );
});
