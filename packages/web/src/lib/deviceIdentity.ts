// Who this surface is, stated to the server on every connect (spec/10 §
// Surface linking): in the desktop app the computer's own id and name, in a
// browser its stored id and a name made from the browser and system.

import { getDesktopBridge } from './desktopBridge.js';
import { browserDeviceId } from './deviceId.js';
import { deviceLabel } from './deviceLabel.js';

/** The desktop shell is older than this page and cannot say who it is: the shell itself needs updating. */
export class ShellTooOldError extends Error {
  constructor() {
    super('The desktop app is too old to identify this computer.');
  }
}

export function deviceIdentity(): { deviceId: string; deviceName: string } {
  const bridge = getDesktopBridge();
  if (bridge === undefined) return { deviceId: browserDeviceId(), deviceName: deviceLabel() };
  const desktop = bridge.deviceIdentity;
  if (desktop === undefined) throw new ShellTooOldError();
  if ('error' in desktop)
    throw new Error(`The desktop app has no device identity: ${desktop.error}`);
  return desktop;
}
