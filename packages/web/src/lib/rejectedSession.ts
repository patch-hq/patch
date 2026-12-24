// A credential the server refused ends the session (spec/05 § Loading). The page
// does not try to tidy itself: every store, query and toast the signed-out
// session filled is dropped by starting over, and the sign-in screen that follows
// still says why. The credential and the copies of the server's data go; what the person
// made is still theirs, and is there when they sign in again (spec/12 § Whose data it is).

import { dropServerCopies } from './accountData.js';
import { clearCredential } from './credential.js';

const KEY = 'patch.signedOutBecause';

/** Forget the credential and the server's copies, remember why, and reload into a clean page. */
export async function endRejectedSession(
  reason: string,
  reload: () => void = () => window.location.reload(),
): Promise<void> {
  window.sessionStorage.setItem(KEY, reason);
  clearCredential();
  await dropServerCopies();
  reload();
}

/** Why the last session ended, until the person signs in again. */
export function rejectedReason(): string | null {
  return window.sessionStorage.getItem(KEY);
}

export function clearRejectedReason(): void {
  window.sessionStorage.removeItem(KEY);
}
