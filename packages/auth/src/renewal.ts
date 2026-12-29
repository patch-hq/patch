// Renewing a surface credential (spec/10 § Renewal). A credential minted by QR
// pairing is bound to the public key of the device that paired
// (`surface_pubkey`). Its holder renews it, expired or not, by signing
// `renewalProofMessage` with that device's private key, which never leaves the
// device. The credential alone renews nothing: a copied token still dies at its
// `exp`, and a revoked surface is refused here as everywhere else.

import * as ed from '@noble/ed25519';
import {
  connectionProofMessage,
  deviceKeyProofMessage,
  renewalProofMessage,
  requestProofMessage,
} from '@patch/wire';
import { base64UrlToBytes, bytesToBase64Url } from './base64url.js';
import {
  mintSurfaceCredential,
  SURFACE_CREDENTIAL_DEFAULT_TTL_SECONDS,
  verifySurfaceCredential,
  type SurfaceCredentialClaims,
} from './jwt.js';
import { privateKeyBytes, publicKeyBytes } from './identity.js';

/** How far the proof's time may sit from the server's, either way. */
export const RENEWAL_PROOF_WINDOW_SECONDS = 300;

/** Why a renewal was refused. Each is final for that credential: pair again. */
export type RenewalRefusal =
  | 'invalid credential'
  | 'not renewable'
  | 'bad proof'
  | 'stale proof'
  | 'revoked';

export interface RenewSurfaceCredentialOptions {
  credential: string;
  /** Unix seconds the device signed. */
  at: number;
  /** Ed25519 signature of renewalProofMessage(credential, at), base64url. */
  signature: string;
  userPublicKey: string;
  userPrivateKey: string;
  /** True when the server no longer stands behind this credential, or behind its key renewing it. */
  refused: (claims: SurfaceCredentialClaims & { surface_pubkey: string }) => boolean;
  /** Unix seconds. */
  now: number;
}

export type RenewalResult =
  | { ok: true; credential: string; surfaceId: string; surfacePubkey: string }
  | { ok: false; reason: RenewalRefusal };

export async function renewSurfaceCredential(
  opts: RenewSurfaceCredentialOptions,
): Promise<RenewalResult> {
  let claims;
  try {
    claims = await verifySurfaceCredential(opts.credential, {
      userPublicKey: opts.userPublicKey,
      now: opts.now,
      allowExpired: true,
    });
  } catch {
    return { ok: false, reason: 'invalid credential' };
  }
  if (!claims.surface_pubkey) return { ok: false, reason: 'not renewable' };
  if (Math.abs(opts.now - opts.at) > RENEWAL_PROOF_WINDOW_SECONDS) {
    return { ok: false, reason: 'stale proof' };
  }
  if (
    !signedBy(claims.surface_pubkey, renewalProofMessage(opts.credential, opts.at), opts.signature)
  ) {
    return { ok: false, reason: 'bad proof' };
  }
  const surfacePubkey = claims.surface_pubkey;
  if (opts.refused({ ...claims, surface_pubkey: surfacePubkey })) {
    return { ok: false, reason: 'revoked' };
  }
  // Dated by the proof, so the same request sent again gets the same credential and no longer a life.
  const issuedAt = Math.max(claims.iat, Math.min(opts.at, opts.now));
  const credential = await mintSurfaceCredential({
    userPrivateKey: opts.userPrivateKey,
    surfaceId: claims.surface_id,
    surfaceKind: claims.surface_kind,
    label: claims.label,
    surfacePubkey: claims.surface_pubkey,
    now: issuedAt,
    expiresAt: issuedAt + SURFACE_CREDENTIAL_DEFAULT_TTL_SECONDS,
  });
  return { ok: true, credential, surfaceId: claims.surface_id, surfacePubkey };
}

/** Whether `signature` (base64url) is `publicKey`'s Ed25519 signature of `message`. */
function signedBy(publicKey: string, message: string, signature: string): boolean {
  try {
    return ed.verify(
      base64UrlToBytes(signature),
      new TextEncoder().encode(message),
      publicKeyBytes(publicKey),
    );
  } catch {
    return false;
  }
}

/** What a host sends to show that the credential it presents is its own (`hello.hostProof`). */
export interface HostProof {
  /** Unix seconds the host signed. */
  at: number;
  /** Ed25519 signature of renewalProofMessage(credential, at), base64url. */
  signature: string;
}

export function signHostProof(
  credential: string,
  privateKey: string,
  at: number = Math.floor(Date.now() / 1000),
): HostProof {
  const message = new TextEncoder().encode(renewalProofMessage(credential, at));
  return { at, signature: bytesToBase64Url(ed.sign(message, privateKeyBytes(privateKey))) };
}

/** Whether `proof` was made over `credential` just now, with the key the host registered. */
export function hostProofHolds(
  proof: HostProof,
  opts: { credential: string; publicKey: string; now: number },
): boolean {
  return (
    Math.abs(opts.now - proof.at) <= RENEWAL_PROOF_WINDOW_SECONDS &&
    signedBy(opts.publicKey, renewalProofMessage(opts.credential, proof.at), proof.signature)
  );
}

/** Whether `signature` is `publicKey`'s device answering the challenge its connection was given. */
export const provesConnection = (
  publicKey: string,
  credential: string,
  challenge: string,
  signature: string,
): boolean => signedBy(publicKey, connectionProofMessage(credential, challenge), signature);

/** The proof (`<at>.<signature>`) that a call made now with `credential` is from the holder of `privateKey`. */
export function signRequest(credential: string, privateKey: string): string {
  const at = Math.floor(Date.now() / 1000);
  const message = new TextEncoder().encode(requestProofMessage(credential, at));
  return `${at}.${bytesToBase64Url(ed.sign(message, privateKeyBytes(privateKey)))}`;
}

/** Whether `proof` (`<at>.<signature>`) shows that a call with `credential` is from `publicKey`'s device. */
export function provesRequest(
  publicKey: string,
  credential: string,
  proof: string,
  now: number,
): boolean {
  const [at = '', signature = ''] = proof.split('.');
  return (
    /^\d+$/.test(at) &&
    Math.abs(now - Number(at)) <= RENEWAL_PROOF_WINDOW_SECONDS &&
    signedBy(publicKey, requestProofMessage(credential, Number(at)), signature)
  );
}

/** Why binding a device key was refused. */
export type DeviceKeyRefusal = 'invalid credential' | 'bad proof' | 'stale proof';

export interface BindDeviceKeyOptions {
  /** The caller's current, unexpired credential (its bearer). */
  credential: string;
  /** The device's Ed25519 public key, base64url. */
  publicKey: string;
  /** Unix seconds the device signed. */
  at: number;
  /** Ed25519 signature of deviceKeyProofMessage(credential, publicKey, at), base64url. */
  signature: string;
  userPublicKey: string;
  userPrivateKey: string;
  /** Unix seconds. */
  now: number;
}

export type BindDeviceKeyResult =
  | { ok: true; credential: string; surfaceId: string }
  | { ok: false; reason: DeviceKeyRefusal };

/**
 * Bind a live credential to the device key its holder proves it has, so the
 * credential can be renewed when it runs out. For a credential minted with no
 * key (an account's first device, sign-in by approval) or
 * with one the device does not hold. It adds nothing the holder could not
 * already do: a live credential can pair a new device of its own choosing.
 * The answer is the same credential, with the same expiry, bound to the key.
 * Hardware is set up with one that has no expiry: bound, it has one, since it
 * can now be renewed.
 */
export async function bindDeviceKey(opts: BindDeviceKeyOptions): Promise<BindDeviceKeyResult> {
  let claims;
  try {
    claims = await verifySurfaceCredential(opts.credential, {
      userPublicKey: opts.userPublicKey,
      now: opts.now,
      expectAnyExp: true,
    });
  } catch {
    return { ok: false, reason: 'invalid credential' };
  }
  if (Math.abs(opts.now - opts.at) > RENEWAL_PROOF_WINDOW_SECONDS) {
    return { ok: false, reason: 'stale proof' };
  }
  const message = deviceKeyProofMessage(opts.credential, opts.publicKey, opts.at);
  if (!signedBy(opts.publicKey, message, opts.signature)) return { ok: false, reason: 'bad proof' };
  const credential = await mintSurfaceCredential({
    userPrivateKey: opts.userPrivateKey,
    surfaceId: claims.surface_id,
    surfaceKind: claims.surface_kind,
    label: claims.label,
    surfacePubkey: opts.publicKey,
    now: opts.now,
    // Binding is not renewal: the credential runs out when it would have.
    expiresAt: claims.exp ?? opts.now + SURFACE_CREDENTIAL_DEFAULT_TTL_SECONDS,
  });
  return { ok: true, credential, surfaceId: claims.surface_id };
}
