import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { NewKey, DeviceRow } from './devices.js';

const SPKI_P256 = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const P256_POINT_BYTES = 65;
const ED25519_KEY_BYTES = 32;

type Signed = { kind: 'p256' | 'ed25519'; publicKey: string };

function keyOf({ kind, publicKey }: Signed): KeyObject | undefined {
  const raw = Buffer.from(publicKey, 'base64url');
  const fits =
    kind === 'p256'
      ? raw.length === P256_POINT_BYTES && raw[0] === 4
      : raw.length === ED25519_KEY_BYTES;
  if (!fits) return undefined;
  try {
    return createPublicKey({
      key: Buffer.concat([kind === 'p256' ? SPKI_P256 : SPKI_ED25519, raw]),
      format: 'der',
      type: 'spki',
    });
  } catch {
    return undefined;
  }
}

/** Whether `signature` is the key's over the message's UTF-8 bytes. Anything malformed is not a proof. */
export function signedBy(key: Signed, message: string, signature: string): boolean {
  const object = keyOf(key);
  if (!object) return false;
  const bytes = Buffer.from(message, 'utf8');
  const sig = Buffer.from(signature, 'base64url');
  try {
    return key.kind === 'p256'
      ? verify('sha256', bytes, { key: object, dsaEncoding: 'der' }, sig)
      : verify(null, bytes, object, sig);
  } catch {
    return false;
  }
}

/** What a passkey is asked to sign for a message. */
export const passkeyChallenge = (message: string): string =>
  createHash('sha256').update(message, 'utf8').digest('base64url');

/** The origin the browser signed, which must be an address of the credential's own site. */
function originOf(response: { response?: unknown }, rpId?: string): string {
  const inner = response.response as { clientDataJSON?: unknown } | undefined;
  if (typeof inner?.clientDataJSON !== 'string') throw new Error('no client data');
  const { origin } = JSON.parse(
    Buffer.from(inner.clientDataJSON, 'base64url').toString('utf8'),
  ) as {
    origin?: unknown;
  };
  if (typeof origin !== 'string') throw new Error('no origin');
  if (rpId !== undefined && new URL(origin).hostname !== rpId) {
    throw new Error(`origin ${origin} is not an address of ${rpId}`);
  }
  return origin;
}

export type Passkey = Extract<DeviceRow, { kind: 'webauthn' }>;

/** A passkey assertion checked against the stored credential; the counter to keep, or why not. */
export async function assertionHolds(
  row: Passkey,
  assertion: Record<string, unknown>,
  challenge: string,
): Promise<{ counter: number } | { reason: string }> {
  try {
    const verified = await verifyAuthenticationResponse({
      response: assertion as unknown as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: originOf(assertion, row.rpId),
      expectedRPID: row.rpId,
      credential: {
        id: row.credentialId,
        publicKey: Buffer.from(row.publicKey, 'base64url'),
        counter: row.counter,
      },
      requireUserVerification: true,
    });
    return verified.verified
      ? { counter: verified.authenticationInfo.newCounter }
      : { reason: 'the assertion was not verified' };
  } catch (err) {
    return { reason: err instanceof Error ? err.message : String(err) };
  }
}

/** A passkey registration checked, as the key to keep. */
export async function registrationHolds(
  registration: Record<string, unknown>,
  challenge: string,
): Promise<NewKey | { reason: string }> {
  try {
    const origin = originOf(registration);
    const rpId = new URL(origin).hostname;
    const verified = await verifyRegistrationResponse({
      response: registration as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpId,
      requireUserVerification: true,
    });
    if (!verified.verified) return { reason: 'the registration was not verified' };
    const { credential } = verified.registrationInfo;
    return {
      kind: 'webauthn',
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      credentialId: credential.id,
      counter: credential.counter,
      rpId,
    };
  } catch (err) {
    return { reason: err instanceof Error ? err.message : String(err) };
  }
}
