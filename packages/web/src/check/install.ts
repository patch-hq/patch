import type { DeviceChecker } from '@patch/client';
import { setDeviceChecker } from '@patch/client';
import { getDesktopBridge, type PatchDesktopBridge } from '../lib/desktopBridge.js';
import { deviceLabel } from '../lib/deviceLabel.js';
import { passkeyChecker } from './passkey.js';

type DesktopCheck = NonNullable<PatchDesktopBridge['check']>;

const desktopChecker = (check: DesktopCheck): DeviceChecker => ({
  kind: check.kind,
  status: () => check.status(),
  async prove(challenge, what, setUp) {
    const signed = await check.sign(challenge.message, what);
    if (signed === 'cancelled') return signed;
    return {
      id: challenge.id,
      kind: check.kind,
      signature: signed.signature,
      ...(setUp ? { publicKey: signed.publicKey } : {}),
    };
  },
});

/**
 * Inside the desktop app the check is the app's own. An app too old to have one has none: it says so, and a passkey is
 * never used in its place.
 */
export function installDeviceChecker(): void {
  const bridge = getDesktopBridge();
  if (!bridge) return setDeviceChecker(passkeyChecker, deviceLabel);
  const name =
    bridge.deviceIdentity && 'deviceName' in bridge.deviceIdentity
      ? bridge.deviceIdentity.deviceName
      : null;
  setDeviceChecker(bridge.check ? desktopChecker(bridge.check) : null, () =>
    name ? `Patch on ${name}` : deviceLabel(),
  );
}
