// A call in the menu bar: a call in a hidden window is still shown, with End.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrayCalls, parseTrayCall, trayCallMenuItems, trayTitle, trayToolTip } from './tray-call';

const CALL = { label: 'On call', chat: 'Manager' };

test('a window’s call shows until that window reports none', () => {
  const calls = new TrayCalls();
  assert.equal(calls.current(), null);
  assert.equal(calls.set(7, CALL), true);
  assert.deepEqual(calls.current(), { windowId: 7, call: CALL });
  // Another window with no call does not clear it.
  assert.equal(calls.set(9, null), false);
  assert.deepEqual(calls.current(), { windowId: 7, call: CALL });
  assert.equal(calls.set(7, null), true);
  assert.equal(calls.current(), null);
});

test('a change of state is reported, a repeat is not', () => {
  const calls = new TrayCalls();
  calls.set(7, CALL);
  assert.equal(calls.set(7, CALL), false);
  assert.equal(calls.set(7, { ...CALL, label: 'Lost contact' }), true);
});

test('the call’s state is written beside the icon, and nothing without one', () => {
  assert.equal(trayTitle(CALL), ' On call');
  assert.equal(trayTitle(null), '');
  assert.equal(trayToolTip(CALL), 'Patch — On call · Manager');
  assert.equal(trayToolTip(null), 'Patch');
});

test('the menu leads with the call, Show call and End call', () => {
  let shown = 0;
  let ended = 0;
  const items = trayCallMenuItems(CALL, { show: () => shown++, end: () => ended++ });
  assert.deepEqual(
    items.map((i) => i.label ?? i.type),
    ['On call · Manager', 'Show call', 'End call', 'separator'],
  );
  assert.equal(items[0]!.enabled, false);
  (items[2]!.click as () => void)();
  assert.equal(ended, 1);
  (items[1]!.click as () => void)();
  assert.equal(shown, 1);
  assert.deepEqual(trayCallMenuItems(null, { show: () => {}, end: () => {} }), []);
});

test('a window may send a call or null; anything else is refused loudly', () => {
  assert.deepEqual(parseTrayCall(CALL), CALL);
  assert.equal(parseTrayCall(null), null);
  assert.throws(() => parseTrayCall({ label: '', chat: 'x' }));
  assert.throws(() => parseTrayCall('on call'));
});
