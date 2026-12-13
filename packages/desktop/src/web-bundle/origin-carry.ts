// The one-time move to `patch://app` (spec/05 § Desktop web bundle). Browser
// storage belongs to an origin, and before this the window's origin was a
// loopback port or the server's own address, so the sign-in and the device key
// sit there. The first launch on the fixed origin copies them across so nobody
// is signed out; the chat-list copy and feed position are NOT copied, so the
// list starts empty and fills from the server.

/** What the page needs to stay signed in, and nothing that describes a list it has seen. */
export const CARRIED_KEYS = [
  'patch.credential.v1',
  'patch.devicePrivateKey.v1',
  'patch.deviceId',
] as const;

export type Carried = Partial<Record<(typeof CARRIED_KEYS)[number], string>>;

/** When a credential was issued (seconds), or null when it is not one. */
export function issuedAt(credential: string): number | null {
  try {
    const iat = JSON.parse(Buffer.from(credential.split('.')[1] ?? '', 'base64url').toString())
      .iat as unknown;
    return typeof iat === 'number' ? iat : null;
  } catch {
    return null;
  }
}

/**
 * Which origin's sign-in to carry: the one holding the newest credential, which
 * is the origin the window last renewed it in. The credential and its device
 * key move together, because the credential is bound to that key. Null when no
 * origin holds a usable credential and a device key.
 */
export function pickCarry(found: Array<{ origin: string; values: Carried }>): {
  origin: string;
  values: Carried;
} | null {
  let best: { origin: string; values: Carried; at: number } | null = null;
  for (const f of found) {
    const credential = f.values['patch.credential.v1'];
    if (credential === undefined || f.values['patch.devicePrivateKey.v1'] === undefined) continue;
    const at = issuedAt(credential);
    if (at !== null && (best === null || at > best.at)) best = { ...f, at };
  }
  return best;
}
