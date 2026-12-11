// POST /api/auth/renew (spec/10 § Renewal): an expired phone credential is
// renewed for the device that holds the key it was paired with, and refused
// for good otherwise.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrivateKey, sign } from 'node:crypto';
import { renewalProofMessage } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential, verifySurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(41));
const device = generateUserKeypair(() => new Uint8Array(32).fill(42));

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function proof(credential: string, at = Math.floor(Date.now() / 1000)) {
  const key = createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: device.privateKey, x: device.publicKey },
    format: 'jwk',
  });
  const signature = b64url(sign(null, Buffer.from(renewalProofMessage(credential, at)), key));
  return { credential, at, signature };
}

describe('POST /api/auth/renew', () => {
  let dir: string;
  let registry: Registry;
  let credential: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-renew-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    const now = Math.floor(Date.now() / 1000);
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'Pixel',
      issuedAt: now - 100_000,
      deviceId: 'android-1',
    });
    credential = await mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'Pixel',
      now: now - 100_000,
      expiresAt: now - 60,
      surfacePubkey: device.publicKey,
    });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function post(payload: object) {
    const { app } = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    try {
      return await app.inject({ method: 'POST', url: '/api/auth/renew', payload });
    } finally {
      await app.close();
    }
  }

  it('answers an expired credential and its proof with a live one for the same surface', async () => {
    const res = await post(proof(credential));
    expect(res.statusCode).toBe(200);
    const fresh = (res.json() as { credential: string }).credential;
    const claims = await verifySurfaceCredential(fresh, { userPublicKey: account.publicKey });
    expect(claims.surface_id).toBe('phone-1');
    expect(claims.surface_pubkey).toBe(device.publicKey);
  });

  it('refuses a revoked surface', async () => {
    registry.revoke('phone-1');
    const res = await post(proof(credential));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'revoked' });
  });

  it('refuses a surface that is no longer on the account', async () => {
    const stranger = await mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId: 'gone-1',
      surfaceKind: 'mobile',
      label: 'Old',
      surfacePubkey: device.publicKey,
    });
    const res = await post(proof(stranger));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'revoked' });
  });

  it('refuses the credential alone, without a proof by its device key', async () => {
    const res = await post({ ...proof(credential), signature: b64url(new Uint8Array(64)) });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'bad proof' });
  });

  it('refuses a malformed body', async () => {
    const res = await post({ credential });
    expect(res.statusCode).toBe(400);
  });
});
