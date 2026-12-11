// The phone's hello, and what the server's answer to it says about the
// credential it carried. The one owner of that reading: the live connection
// (src/api/ws.ts) and the check a pairing link gets before it is adopted
// (src/lib/credentialLink.ts) both ask here, so "refused" means the same thing
// to each of them.

import { CLOSE_AUTH_FAILED, WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { mobileBuildInfo } from './buildInfo';
import { deviceIdentity } from './deviceIdentity';

/** The hello this phone opens every socket with. */
export function helloFrame(credential: string): WireEvent {
  // Report what this phone is really running (native APK version + the JS
  // bundle actually executing) so the update panel can spot a phone left
  // behind — spec/11 § Version reporting.
  const build = mobileBuildInfo();
  return {
    type: 'hello',
    clientType: 'surface-mobile',
    clientVersion: build.version,
    protocol: WIRE_PROTOCOL_VERSION,
    ...(build.gitSha ? { clientGitSha: build.gitSha } : {}),
    ...(build.builtAt ? { clientBuiltAt: build.builtAt } : {}),
    auth: credential,
    ...deviceIdentity(),
  };
}

/** What the server said about a credential: took it, or refused it for good. */
export type CredentialVerdict = { kind: 'accepted' } | { kind: 'refused'; reason: string };

/**
 * The verdict a frame carries, or null when it carries none. `auth.revoked`
 * comes ahead of the 4401 close and names the reason (`surface revoked`,
 * `invalid credential`, …).
 */
export function verdictOfFrame(event: { type: string; reason?: string }): CredentialVerdict | null {
  if (event.type === 'auth.ok') return { kind: 'accepted' };
  if (event.type === 'auth.revoked') return { kind: 'refused', reason: event.reason ?? '' };
  return null;
}

/**
 * The verdict a close carries, or null for a link that merely dropped. 4401 is
 * the hub refusing the credential (ws-hub CLOSE_AUTH_FAILED): no retry can fix
 * it.
 */
export function verdictOfClose(code?: number, reason?: string): CredentialVerdict | null {
  if (code !== CLOSE_AUTH_FAILED) return null;
  return { kind: 'refused', reason: reason && reason.length > 0 ? reason : 'invalid credential' };
}
