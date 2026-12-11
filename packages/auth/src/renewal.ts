// Renewing a surface credential (spec/10 § Renewal). A credential minted by QR
// pairing is bound to the public key of the device that paired
// (`surface_pubkey`). Its holder renews it, expired or not, by signing
// `renewalProofMessage` with that device's private key, which never leaves the
// device. The credential alone renews nothing: a copied token still dies at its
// `exp`, and a revoked surface is refused here as everywhere else.

import * as ed from '@noble/ed25519';
import { renewalProofMessage } from '@patch/wire';
import { base64UrlToBytes } from './base64url.js';
import { mintSurfaceCredential, verifySurfaceCredential } from './jwt.js';
import { publicKeyBytes } from './identity.js';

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
  /** True when the surface is revoked or no longer known. */
  isRevoked: (surfaceId: string) => boolean;
  /** Unix seconds. */
  now: number;
}

export type RenewalResult =
  | { ok: true; credential: string; surfaceId: string }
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
  let signed = false;
  try {
    signed = ed.verify(
      base64UrlToBytes(opts.signature),
      new TextEncoder().encode(renewalProofMessage(opts.credential, opts.at)),
      publicKeyBytes(claims.surface_pubkey),
    );
  } catch {
    signed = false;
  }
  if (!signed) return { ok: false, reason: 'bad proof' };
  if (opts.isRevoked(claims.surface_id)) return { ok: false, reason: 'revoked' };
  const credential = await mintSurfaceCredential({
    userPrivateKey: opts.userPrivateKey,
    surfaceId: claims.surface_id,
    surfaceKind: claims.surface_kind,
    label: claims.label,
    surfacePubkey: claims.surface_pubkey,
    now: opts.now,
  });
  return { ok: true, credential, surfaceId: claims.surface_id };
}
