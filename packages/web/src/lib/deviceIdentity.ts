// Who this surface is, stated to the server on every connect (spec/10 §
// Surface linking): in the desktop app the computer's own id and name, in a
// browser its stored id and a name made from the browser and system.

import { getDesktopBridge } from './desktopBridge.js';
import { browserDeviceId } from './deviceId.js';
import { deviceLabel } from './deviceLabel.js';

export function deviceIdentity(): { deviceId: string; deviceName: string } {
  const bridge = getDesktopBridge();
  if (bridge === undefined) return { deviceId: browserDeviceId(), deviceName: deviceLabel() };
  const desktop = bridge.deviceIdentity;
  // A desktop app released before devices had an identity (≤ 1.1.2049) is still
  // served: it says who it is the way a browser does, and its own updater moves it
  // to the server's release, after which it uses the computer's id.
  if (desktop === undefined) return { deviceId: browserDeviceId(), deviceName: deviceLabel() };
  if ('error' in desktop)
    throw new Error(`The desktop app has no device identity: ${desktop.error}`);
  return desktop;
}
