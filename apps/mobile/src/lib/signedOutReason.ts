import { SESSION_EXPIRED } from './renewCredential';

/**
 * Why this phone was signed out, in words, for each reason that can reach this
 * screen: the server's refusals (ws/hello.ts, a revocation's own reason) and
 * an expired credential the server would not renew (src/lib/renewCredential.ts).
 * Null when it was never signed in, which is no sign-out to explain.
 */
export function signedOutReason(reason: string): string | null {
  switch (reason) {
    case 'this device is not linked yet':
      return null;
    case 'surface revoked':
    case 'revoked':
      return 'This phone was removed from your linked devices.';
    case 'surface merged into the same device':
      return 'This phone was linked again, which replaced this sign-in.';
    case SESSION_EXPIRED:
      return 'Its sign-in ran out and could not be renewed.';
    case 'no account':
      return 'Patch was reset on your computer.';
    case 'invalid credential':
      return 'Patch on your computer no longer recognises it.';
    default:
      return 'Patch refused its sign-in.';
  }
}
