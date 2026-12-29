// What becomes of the sign-in a page kept in its own storage (spec/10 § On the
// desktop). Browser storage belongs to an origin: it is in `patch://app`, or, in
// an app not opened since before that, in the loopback or server address the
// window had then.

import { isSeed } from '../device-key';

const CREDENTIAL = 'patch.credential.v1';
const DEVICE_KEY = 'patch.devicePrivateKey.v1';
const DEVICE_ID = 'patch.deviceId';

/** Everything one origin's storage holds. */
export type Stored = Record<string, string>;

/** When a credential was issued (seconds), or null when it is not one. */
function issuedAt(credential: string | undefined): number | null {
  try {
    const iat = JSON.parse(Buffer.from(credential?.split('.')[1] ?? '', 'base64url').toString())
      .iat as unknown;
    return typeof iat === 'number' ? iat : null;
  } catch {
    return null;
  }
}

export const holdsDeviceKey = (values: Stored): boolean => isSeed(values[DEVICE_KEY]);

/**
 * The device key to go on using, and what the app origin's storage keeps. The key
 * is the app origin's own; else that of the older origin holding the newest
 * credential, which is where the window last renewed it. A chat list or a place in
 * the feed that an older origin holds is not carried: they fill from the server.
 */
export function settle(app: Stored, older: Stored[]): { seed: string | null; keep: Stored } {
  const from = holdsDeviceKey(app)
    ? app
    : older
        .filter((o) => holdsDeviceKey(o) && issuedAt(o[CREDENTIAL]) !== null)
        .sort((a, b) => issuedAt(b[CREDENTIAL])! - issuedAt(a[CREDENTIAL])!)[0];
  const keep = { ...app };
  if (from?.[DEVICE_ID] !== undefined) keep[DEVICE_ID] = from[DEVICE_ID];
  delete keep[CREDENTIAL];
  delete keep[DEVICE_KEY];
  return { seed: from?.[DEVICE_KEY] ?? null, keep };
}
