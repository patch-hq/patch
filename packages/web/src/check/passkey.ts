// A browser's device check: a passkey, with the person's verification required (spec/10 § Device check).

import type { CheckChallenge, CheckProof } from '@patch/wire';
import type { CheckerStatus, DeviceChecker } from '@patch/client';

const KEY = 'patch.check.passkey';
const ALGORITHMS = [-7, -257];

const bytes = (b64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

type Json = Record<string, unknown>;
const toJson = (credential: Credential): Json =>
  (credential as unknown as { toJSON(): Json }).toJSON();

/** A passkey needs a secure context and a name, not an address. */
function usable(): boolean {
  const { hostname } = location;
  const address = /^[\d.]+$/.test(hostname) || hostname.includes(':');
  return (
    window.isSecureContext &&
    !address &&
    typeof PublicKeyCredential !== 'undefined' &&
    typeof PublicKeyCredential.prototype.toJSON === 'function'
  );
}

export const passkeyChecker: DeviceChecker = {
  kind: 'webauthn',
  status: async (): Promise<CheckerStatus> => (usable() ? 'ready' : 'unsupported'),
  async prove(
    challenge: CheckChallenge,
    _what: string,
    setUp: boolean,
  ): Promise<CheckProof | 'cancelled'> {
    const { webauthn } = challenge;
    try {
      if (setUp) {
        const made = await navigator.credentials.create({
          publicKey: {
            challenge: bytes(webauthn.challenge),
            rp: { name: 'Patch' },
            user: {
              id: bytes(webauthn.userId),
              name: webauthn.userName,
              displayName: webauthn.userName,
            },
            pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: 'public-key', alg })),
            authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
          },
        });
        if (!made) return 'cancelled';
        localStorage.setItem(KEY, made.id);
        return { id: challenge.id, kind: 'webauthn', registration: toJson(made) };
      }
      const held = localStorage.getItem(KEY);
      const got = await navigator.credentials.get({
        publicKey: {
          challenge: bytes(webauthn.challenge),
          userVerification: 'required',
          ...(held ? { allowCredentials: [{ type: 'public-key', id: bytes(held) }] } : {}),
        },
      });
      if (!got) return 'cancelled';
      return { id: challenge.id, kind: 'webauthn', assertion: toJson(got) };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotAllowedError') return 'cancelled';
      throw e;
    }
  },
};
