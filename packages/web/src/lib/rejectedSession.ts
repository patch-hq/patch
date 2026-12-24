// A credential the server refused ends the session (spec/05 § Loading). The page
// does not try to tidy itself: every store, query and toast the signed-out
// session filled is dropped by starting over, and the sign-in screen that follows
// still says why. Only the credential goes: what the person made is still theirs,
// and is there when they sign in again (spec/12 § Whose data it is).

import { clearCredential } from './credential.js';

const KEY = 'patch.signedOutBecause';

/** Forget the credential, remember why, and reload into a clean page. */
export function endRejectedSession(
  reason: string,
  reload: () => void = () => window.location.reload(),
): void {
  window.sessionStorage.setItem(KEY, reason);
  clearCredential();
  reload();
}

/** Why the last session ended, until the person signs in again. */
export function rejectedReason(): string | null {
  return window.sessionStorage.getItem(KEY);
}

export function clearRejectedReason(): void {
  window.sessionStorage.removeItem(KEY);
}
