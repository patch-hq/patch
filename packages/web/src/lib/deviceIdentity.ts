// Who this surface is, stated to the server on every connect (spec/10 §
// Surface linking): in the desktop app the computer's own id and name, in a
// browser its stored id and a name made from the browser and system.

import { getDesktopBridge } from './desktopBridge.js';
import { browserDeviceId } from './deviceId.js';
import { deviceLabel } from './deviceLabel.js';

export function deviceIdentity(): { deviceId: string; deviceName: string } {
  const desktop = getDesktopBridge()?.deviceIdentity;
  if (desktop === undefined) return { deviceId: browserDeviceId(), deviceName: deviceLabel() };
  if ('error' in desktop)
    throw new Error(`The desktop app has no device identity: ${desktop.error}`);
  return desktop;
}
