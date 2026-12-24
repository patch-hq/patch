// Signing out: the credential goes and so does everything of the account on this browser
// (spec/05 § Loading, Device copy; spec/12 § Whose data it is). Awaited by the sign-out path,
// so the deletes finish before the page reloads.

import { clearCredential } from './credential.js';
import { leaveAccount } from './accountData.js';

export async function forgetAccountOnDevice(): Promise<void> {
  clearCredential();
  await leaveAccount();
}
