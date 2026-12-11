// The phone's hello, and what the server's answer to it says about the
// credential it carried. The one owner of that reading: the live connection
// (src/api/ws.ts) and the check a pairing link gets before it is adopted
// (src/lib/credentialLink.ts) both ask here, so "refused" means the same thing
// to each of them.

import {
  AUTH_CLOSE_REASONS,
  CLOSE_AUTH_FAILED,
  WIRE_PROTOCOL_VERSION,
  type WireEvent,
} from '@patch/wire';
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

/**
 * What the server said about a credential: took it; it has aged out and can be
 * renewed (the pairing stays); the server failed while checking it (dial
 * again); or refused it for good. Only `refused` signs the phone out.
 */
export type CredentialVerdict =
  | { kind: 'accepted' }
  | { kind: 'expired' }
  | { kind: 'retry'; reason: string }
  | { kind: 'refused'; reason: string };

/**
 * The verdict a frame carries, or null when it carries none. `auth.revoked`
 * and `auth.expired` come ahead of the 4401 close and name the reason
 * (`surface revoked`, `invalid credential`, `credential expired`).
 */
export function verdictOfFrame(event: { type: string; reason?: string }): CredentialVerdict | null {
  if (event.type === 'auth.ok') return { kind: 'accepted' };
  if (event.type === 'auth.expired') return { kind: 'expired' };
  if (event.type === 'auth.revoked') return { kind: 'refused', reason: event.reason ?? '' };
  return null;
}

/**
 * The verdict a close carries, or null for a link that merely dropped. 4401 is
 * the hub turning the hello away (ws-hub CLOSE_AUTH_FAILED); its reason says
 * whether for good. The server's reasons for "not for good" are shared
 * (AUTH_CLOSE_REASONS); every other one is a refusal.
 */
export function verdictOfClose(code?: number, reason?: string): CredentialVerdict | null {
  if (code !== CLOSE_AUTH_FAILED) return null;
  if (reason === AUTH_CLOSE_REASONS.expired) return { kind: 'expired' };
  if (reason === AUTH_CLOSE_REASONS.error) return { kind: 'retry', reason };
  return { kind: 'refused', reason: reason && reason.length > 0 ? reason : 'invalid credential' };
}
