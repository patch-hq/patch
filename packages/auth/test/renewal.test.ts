// Renewing a surface credential with the device key it is bound to (spec/10 § Renewal).

import { describe, it, expect } from 'vitest';
import * as ed from '@noble/ed25519';
import { renewalProofMessage } from '@patch/wire';
import {
  generateUserKeypair,
  mintSurfaceCredential,
  renewSurfaceCredential,
  verifySurfaceCredential,
  type RenewSurfaceCredentialOptions,
} from '../src/index.js';
import { base64UrlToBytes, bytesToBase64Url } from '../src/base64url.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(1));
const device = generateUserKeypair(() => new Uint8Array(32).fill(2));
const other = generateUserKeypair(() => new Uint8Array(32).fill(3));
const NOW = 1_800_000_000;

function sign(key: string, credential: string, at: number): string {
  return bytesToBase64Url(
    ed.sign(new TextEncoder().encode(renewalProofMessage(credential, at)), base64UrlToBytes(key)),
  );
}

async function expired(opts: { pubkey?: string } = {}): Promise<string> {
  return mintSurfaceCredential({
    userPrivateKey: account.privateKey,
    surfaceId: 'phone-1',
    surfaceKind: 'mobile',
    label: 'Pixel',
    now: NOW - 100_000,
    expiresAt: NOW - 10,
    ...(opts.pubkey ? { surfacePubkey: opts.pubkey } : {}),
  });
}

function renew(
  credential: string,
  over: Partial<RenewSurfaceCredentialOptions> = {},
): ReturnType<typeof renewSurfaceCredential> {
  return renewSurfaceCredential({
    credential,
    at: NOW,
    signature: sign(device.privateKey, credential, NOW),
    userPublicKey: account.publicKey,
    userPrivateKey: account.privateKey,
    isRevoked: () => false,
    now: NOW,
    ...over,
  });
}

describe('renewSurfaceCredential', () => {
  it('renews an expired credential for the device it is bound to', async () => {
    const old = await expired({ pubkey: device.publicKey });
    const result = await renew(old);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const claims = await verifySurfaceCredential(result.credential, {
      userPublicKey: account.publicKey,
      now: NOW,
    });
    expect(claims).toMatchObject({
      surface_id: 'phone-1',
      surface_kind: 'mobile',
      label: 'Pixel',
      surface_pubkey: device.publicKey,
    });
    expect(claims.exp).toBeGreaterThan(NOW);
  });

  it('refuses a signature by any other key', async () => {
    const old = await expired({ pubkey: device.publicKey });
    expect(await renew(old, { signature: sign(other.privateKey, old, NOW) })).toEqual({
      ok: false,
      reason: 'bad proof',
    });
  });

  it('refuses a signature over another credential', async () => {
    const old = await expired({ pubkey: device.publicKey });
    expect(await renew(old, { signature: sign(device.privateKey, 'x.y.z', NOW) })).toEqual({
      ok: false,
      reason: 'bad proof',
    });
  });

  it('refuses a proof from too far from now', async () => {
    const old = await expired({ pubkey: device.publicKey });
    const at = NOW - 3600;
    expect(await renew(old, { at, signature: sign(device.privateKey, old, at) })).toEqual({
      ok: false,
      reason: 'stale proof',
    });
  });

  it('refuses a credential bound to no device key', async () => {
    expect(await renew(await expired())).toEqual({ ok: false, reason: 'not renewable' });
  });

  it('refuses a revoked surface', async () => {
    const old = await expired({ pubkey: device.publicKey });
    expect(await renew(old, { isRevoked: () => true })).toEqual({ ok: false, reason: 'revoked' });
  });

  it('refuses a credential signed by another account', async () => {
    const forged = await mintSurfaceCredential({
      userPrivateKey: other.privateKey,
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'Pixel',
      now: NOW - 100,
      expiresAt: NOW - 10,
      surfacePubkey: device.publicKey,
    });
    expect(await renew(forged)).toEqual({ ok: false, reason: 'invalid credential' });
  });
});

describe('verifySurfaceCredential allowExpired', () => {
  it('still says expired without it', async () => {
    const old = await expired({ pubkey: device.publicKey });
    await expect(
      verifySurfaceCredential(old, { userPublicKey: account.publicKey, now: NOW }),
    ).rejects.toThrow(/expired/);
  });
});
