// Whether a person's app has shown it holds its device key (spec/10 § Proof of the device key). A
// credential can be copied off a disk; a key cannot be shown without it. An app that proves its key
// is held to it from then on, so a copy of its credential, wherever it is used and whatever protocol
// it claims, is `unproved` and does what a terminal's may (`caller.ts`). A screen or a TV is held the
// same way, and a copy of its token does nothing.

import { randomBytes } from 'node:crypto';
import {
  isDeviceSurfaceKind,
  provesConnection,
  provesRequest,
  type SurfaceCredentialClaims,
} from '@patch/auth';
import { DEVICE_PROOF_HEADER, DEVICE_PROOF_PROTOCOL } from '@patch/wire';
import type { FastifyRequest } from 'fastify';
import type { Registry } from '../registry.js';
import { isPersonsApp } from './caller.js';

export type ProofRegistry = Pick<
  Registry,
  'getSurfaceCredentials' | 'recordProvenKey' | 'mustProveKey'
>;

/** Asks the app at the other end of a socket to sign this; undefined when it has no key. */
export type Prove = (challenge: string) => Promise<string | undefined>;

type Claims = Pick<SurfaceCredentialClaims, 'surface_id' | 'surface_kind' | 'surface_pubkey'>;

const keyOf = (registry: ProofRegistry, claims: Claims): string | undefined =>
  registry.getSurfaceCredentials(claims.surface_id)?.devicePublicKey ?? claims.surface_pubkey;

/** Whether a connection has to go without its surface's rights, once it has been asked to prove its key. */
export async function connectionUnproved(
  registry: ProofRegistry,
  claims: Claims,
  hello: { credential: string; protocol: number },
  prove: Prove,
): Promise<boolean> {
  const surfaceId = claims.surface_id;
  const hardware = isDeviceSurfaceKind(claims.surface_kind);
  if (!hardware && !isPersonsApp({ surfaceId, surfaceKind: claims.surface_kind })) return false;
  const key = keyOf(registry, claims);
  if (key !== undefined && hello.protocol >= DEVICE_PROOF_PROTOCOL) {
    const challenge = randomBytes(32).toString('base64url');
    const signature = await prove(challenge);
    if (signature !== undefined && provesConnection(key, hello.credential, challenge, signature)) {
      // Hardware is held by a proof that carries the time (below): one whose clock is wrong can give no other.
      if (!hardware) registry.recordProvenKey(surfaceId, key);
      return false;
    }
  }
  return registry.mustProveKey(surfaceId);
}

/** The same for one REST call or a device's control socket, by the proof it carries. */
export function requestUnproved(
  registry: ProofRegistry,
  claims: Claims,
  credential: string,
  proof: string | undefined,
  nowSec: number,
): boolean {
  const held = registry.mustProveKey(claims.surface_id);
  const hardware = isDeviceSurfaceKind(claims.surface_kind);
  if (!held && !hardware) return false;
  const key = keyOf(registry, claims);
  if (key === undefined || proof === undefined || !provesRequest(key, credential, proof, nowSec)) {
    return held;
  }
  if (hardware) registry.recordProvenKey(claims.surface_id, key);
  return false;
}

/** Whether a host's call is signed with the key it was added with: its credential alone may be a copy. */
export function hostProves(
  registry: Pick<Registry, 'getDaemonKey'>,
  hostId: string,
  req: Pick<FastifyRequest, 'headers'>,
): boolean {
  const key = registry.getDaemonKey(hostId)?.publicKey;
  const credential = (req.headers.authorization ?? '').slice('Bearer '.length).trim();
  const proof = proofOf(req);
  const nowSec = Math.floor(Date.now() / 1000);
  return key !== undefined && proof !== undefined && provesRequest(key, credential, proof, nowSec);
}

/** The proof a call or a socket's opening request carries in its headers. */
export const proofOf = (req: Pick<FastifyRequest, 'headers'>): string | undefined =>
  [req.headers[DEVICE_PROOF_HEADER]].flat()[0];
