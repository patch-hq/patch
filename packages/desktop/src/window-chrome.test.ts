// spec/05 § Desktop packaging (Electron) → Window chrome. The main window and
// every child window drop the native title bar so the SPA reaches the top edge
// (App Updates: "clean at top, no patch top bar"), and the renderer keeps
// the traffic lights' strip clear.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  overlayTitleBarSupported,
  windowChrome,
  TRAFFIC_LIGHT_INSET,
  TRAFFIC_LIGHT_POSITION,
} from './window-chrome';

test('macOS hides the title bar so the window content starts at the top edge', () => {
  assert.equal(overlayTitleBarSupported('darwin'), true);
  assert.deepEqual(windowChrome('darwin'), {
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 18, y: 31 },
  });
});

test('hidden, NOT frameless — the traffic lights survive, so the window can still be closed', () => {
  // `frame: false` would remove close/minimise/zoom outright, and Patch's ⌘W
  // only hides the main window. Whatever else this config says, it must never
  // be the frameless variant.
  const chrome = windowChrome('darwin') as Record<string, unknown>;
  assert.equal(chrome['frame'], undefined, 'must not set frame — that drops the traffic lights');
  assert.equal(chrome['titleBarStyle'], 'hidden');
});

test('other platforms keep their native frame rather than lose every window control', () => {
  // On Windows/Linux `titleBarStyle: 'hidden'` removes the controls and puts
  // nothing back, so a window opened that way cannot be closed at all.
  for (const platform of ['linux', 'win32', 'freebsd']) {
    assert.equal(overlayTitleBarSupported(platform), false, platform);
    assert.deepEqual(windowChrome(platform), { autoHideMenuBar: true }, platform);
  }
});

test('the traffic-light strip is wide enough for the lights it has to clear', () => {
  // Three 12px buttons on a 20px pitch from x, i.e. x + 52 is their right edge.
  const lightsEnd = TRAFFIC_LIGHT_POSITION.x + 52;
  assert.ok(
    TRAFFIC_LIGHT_INSET > lightsEnd,
    `inset ${TRAFFIC_LIGHT_INSET} must clear the lights (they end at ${lightsEnd})`,
  );
});
