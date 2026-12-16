// This phone's fixed identity and name for the server's device list (spec/10 §
// Surface linking). The id is the app-scoped Android id: it survives app
// updates and pairing again, so pairing again updates this phone's entry
// instead of adding another. Patch Voice's carries a `voice:` prefix, so it is a
// device of its own and never merges with the phone app on the same phone
// (spec/07 § Voice-only app). The name is the phone's own ("Fairphone 4").

import * as Application from 'expo-application';
import * as Device from 'expo-device';
import { deviceIdFor } from './appVariant';

interface DeviceIdentity {
  deviceId: string;
  deviceName: string;
}

export function deviceIdentity(): DeviceIdentity {
  const deviceId = Application.getAndroidId();
  if (!deviceId) throw new Error('This phone did not give the app an id to identify it by.');
  const deviceName = Device.deviceName ?? Device.modelName;
  if (!deviceName) throw new Error('This phone did not report a name.');
  return { deviceId: deviceIdFor(deviceId), deviceName };
}
