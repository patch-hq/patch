// Whether a person's app has shown it holds its device key (spec/10 § Proof of the device key). A
// credential can be copied off a disk; a key cannot be shown without it. An app that proves its key
// is held to it from then on, so a copy of its credential, wherever it is used and whatever protocol
// it claims, is `unproved` and does what a terminal's may (`caller.ts`).

import { randomBytes } from 'node:crypto';
import { provesConnection, provesRequest, type SurfaceCredentialClaims } from '@patch/auth';
import { DEVICE_PROOF_PROTOCOL } from '@patch/wire';
import type { Registry } from '../registry.js';
import { isPersonsApp } from './caller.js';

export type ProofRegistry = Pick<
  Registry,
  'getSurfaceCredentials' | 'recordProvenKey' | 'mustProveKey'
>;

/** Asks the app at the other end of a socket to sign this; undefined when it has no key. */
export type Prove = (challenge: string) => Promise<string | undefined>;

const keyOf = (registry: ProofRegistry, claims: SurfaceCredentialClaims): string | undefined =>
  registry.getSurfaceCredentials(claims.surface_id)?.devicePublicKey ?? claims.surface_pubkey;

/** Whether a connection has to go without a person's rights, once its app has been asked to prove its key. */
export async function connectionUnproved(
  registry: ProofRegistry,
  claims: SurfaceCredentialClaims,
  hello: { credential: string; protocol: number },
  prove: Prove,
): Promise<boolean> {
  const surfaceId = claims.surface_id;
  if (!isPersonsApp({ surfaceId, surfaceKind: claims.surface_kind })) return false;
  const key = keyOf(registry, claims);
  if (key !== undefined && hello.protocol >= DEVICE_PROOF_PROTOCOL) {
    const challenge = randomBytes(32).toString('base64url');
    const signature = await prove(challenge);
    if (signature !== undefined && provesConnection(key, hello.credential, challenge, signature)) {
      registry.recordProvenKey(surfaceId, key);
      return false;
    }
  }
  return registry.mustProveKey(surfaceId);
}

/** The same for one REST call, by the proof it carries. */
export function requestUnproved(
  registry: ProofRegistry,
  claims: SurfaceCredentialClaims,
  credential: string,
  proof: string | undefined,
  nowSec: number,
): boolean {
  if (!registry.mustProveKey(claims.surface_id)) return false;
  const key = keyOf(registry, claims);
  return key === undefined || proof === undefined || !provesRequest(key, credential, proof, nowSec);
}
