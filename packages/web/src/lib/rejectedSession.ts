// A credential the server refused ends the session (spec/05 § Loading). The page
// does not try to tidy itself: every store, query and toast the signed-out
// session filled belongs to an account this device no longer holds, and any
// one left behind comes back after the next sign-in (a "could not load settings:
// unauthenticated" raised before the sign-in, a chat list the server never got
// to replace). So the device forgets the account and the page starts over, and
// the sign-in screen that follows still says why.

import { forgetAccountOnDevice } from './forgetAccountOnDevice.js';

const KEY = 'patch.signedOutBecause';

/** Forget the account on this device, remember why, and reload into a clean page. */
export async function endRejectedSession(
  reason: string,
  reload: () => void = () => window.location.reload(),
): Promise<void> {
  window.sessionStorage.setItem(KEY, reason);
  await forgetAccountOnDevice();
  reload();
}

/** Why the last session ended, until the person signs in again. */
export function rejectedReason(): string | null {
  return window.sessionStorage.getItem(KEY);
}

export function clearRejectedReason(): void {
  window.sessionStorage.removeItem(KEY);
}
