// spec/05 § Keep running: open at login is read from the OS, off until turned on,
// and never offered where the app cannot register itself.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OPENED_AT_LOGIN_ARG,
  autostartEntry,
  openAtLoginState,
  setLinuxAutostart,
  setOpenAtLogin,
  type OpenAtLoginHost,
} from './keep-running';

function fakeHost(unavailable: string | null = null) {
  let registered = false;
  const host: OpenAtLoginHost = {
    unavailable,
    registered: () => registered,
    set: (on) => {
      registered = on;
    },
  };
  return { host, os: { remove: () => (registered = false) } };
}

test('off until someone turns it on', () => {
  const { host } = fakeHost();
  assert.deepEqual(openAtLoginState(host), { available: true, enabled: false });
  assert.deepEqual(setOpenAtLogin(host, true), { available: true, enabled: true });
  assert.deepEqual(setOpenAtLogin(host, false), { available: true, enabled: false });
});

test('reads what the OS holds, so an item removed in System Settings reads as off', () => {
  const { host, os } = fakeHost();
  setOpenAtLogin(host, true);
  os.remove();
  assert.equal(openAtLoginState(host).enabled, false);
});

test('where the app cannot register itself it is not offered, and turning it on says why', () => {
  const { host } = fakeHost('Move it to Applications first');
  assert.deepEqual(openAtLoginState(host), { available: false, enabled: false });
  assert.throws(() => setOpenAtLogin(host, true), /Move it to Applications first/);
  assert.deepEqual(setOpenAtLogin(host, false), { available: false, enabled: false });
});

test('a system that does not take the login item is said, not left as a switch that does nothing', () => {
  const host: OpenAtLoginHost = {
    unavailable: null,
    registered: () => false,
    set: () => undefined,
  };
  assert.throws(() => setOpenAtLogin(host, true), /did not turn on/);
});

test('Linux: the autostart entry starts the AppImage in the tray, and is removed when off', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'patch-autostart-')), 'autostart', 'patch.desktop');
  setLinuxAutostart(f, '/home/a/Apps/Patch "x".AppImage', true);
  const entry = readFileSync(f, 'utf8');
  assert.match(entry, /^\[Desktop Entry\]/);
  assert.ok(entry.includes(`Exec="/home/a/Apps/Patch \\"x\\".AppImage" ${OPENED_AT_LOGIN_ARG}`));
  assert.equal(entry, autostartEntry('/home/a/Apps/Patch "x".AppImage'));
  setLinuxAutostart(f, '/x', false);
  assert.equal(existsSync(f), false);
});
