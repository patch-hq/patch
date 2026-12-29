// POST /api/auth/renew (spec/10 § Renewal): an expired phone credential is
// renewed for the device that holds the key it was paired with, and refused
// for good otherwise.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrivateKey, sign } from 'node:crypto';
import { AUTH_CLOSE_REASONS, deviceKeyProofMessage, renewalProofMessage } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential, verifySurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(41));
const device = generateUserKeypair(() => new Uint8Array(32).fill(42));

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

const deviceKey = createPrivateKey({
  key: { kty: 'OKP', crv: 'Ed25519', d: device.privateKey, x: device.publicKey },
  format: 'jwk',
});

function proof(credential: string, at = Math.floor(Date.now() / 1000)) {
  const signature = b64url(sign(null, Buffer.from(renewalProofMessage(credential, at)), deviceKey));
  return { credential, at, signature };
}

function keyProof(credential: string, at = Math.floor(Date.now() / 1000)) {
  const message = deviceKeyProofMessage(credential, device.publicKey, at);
  return {
    publicKey: device.publicKey,
    at,
    signature: b64url(sign(null, Buffer.from(message), deviceKey)),
  };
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

  it('gives a request sent again later the credential it gave the first time', async () => {
    const at = Math.floor(Date.now() / 1000) - 200;
    const first = (await post(proof(credential, at))).json() as { credential: string };
    const { iat } = await verifySurfaceCredential(first.credential, {
      userPublicKey: account.publicKey,
    });
    expect(iat).toBe(at);
    expect((await post(proof(credential, at))).json()).toEqual(first);
  });

  it('refuses a revoked surface', async () => {
    registry.revokeSurface('phone-1');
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

// An account's first device, sign-in by approval and a
// desktop join all mint a credential with no device key the surface holds. The
// surface binds its key while the credential is live, and from then on renews.
describe('POST /api/auth/device-key', () => {
  let dir: string;
  let registry: Registry;
  let live: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-key-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    const now = Math.floor(Date.now() / 1000);
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'Pixel',
      issuedAt: now - 100,
      deviceId: 'android-1',
    });
    live = await mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'Pixel',
      now: now - 100,
    });
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function inject(url: string, payload: object, bearer?: string) {
    const { app } = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    try {
      return await app.inject({
        method: 'POST',
        url,
        payload,
        ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}),
      });
    } finally {
      await app.close();
    }
  }

  it('binds a keyless credential to the device key, and the bound one renews once it runs out', async () => {
    const res = await inject('/api/auth/device-key', keyProof(live), live);
    expect(res.statusCode).toBe(200);
    const bound = (res.json() as { credential: string }).credential;
    const claims = await verifySurfaceCredential(bound, { userPublicKey: account.publicKey });
    expect(claims).toMatchObject({ surface_id: 'phone-1', surface_pubkey: device.publicKey });
    // The keyless one could not renew; the bound one can.
    expect((await inject('/api/auth/renew', proof(live))).json()).toEqual({
      error: 'not renewable',
    });
    const renewed = await inject('/api/auth/renew', proof(bound));
    expect(renewed.statusCode).toBe(200);
  });

  it('needs the live credential as its bearer', async () => {
    expect((await inject('/api/auth/device-key', keyProof(live))).statusCode).toBe(401);
  });

  it('refuses a second key once the surface has proved one', async () => {
    expect((await inject('/api/auth/device-key', keyProof(live), live)).statusCode).toBe(200);
    const other = generateUserKeypair(() => new Uint8Array(32).fill(43));
    const otherKey = createPrivateKey({
      key: { kty: 'OKP', crv: 'Ed25519', d: other.privateKey, x: other.publicKey },
      format: 'jwk',
    });
    const at = Math.floor(Date.now() / 1000);
    const res = await inject(
      '/api/auth/device-key',
      {
        publicKey: other.publicKey,
        at,
        signature: b64url(
          sign(null, Buffer.from(deviceKeyProofMessage(live, other.publicKey, at)), otherKey),
        ),
      },
      live,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'this credential cannot bind a new device key' });
  });

  it('a credential from before the device paired again is refused', async () => {
    registry.pairSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'Pixel',
      issuedAt: Math.floor(Date.now() / 1000),
      deviceId: 'android-1',
    });
    expect((await inject('/api/auth/device-key', keyProof(live), live)).statusCode).toBe(401);
  });

  it('a correctly signed credential for a surface the registry never held is refused', async () => {
    const stray = await mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId: 'never-registered',
      surfaceKind: 'web',
      label: 'x',
    });
    expect((await inject('/api/auth/device-key', keyProof(stray), stray)).statusCode).toBe(401);
  });

  it('refuses a revoked surface', async () => {
    registry.revokeSurface('phone-1');
    expect((await inject('/api/auth/device-key', keyProof(live), live)).statusCode).toBe(401);
  });

  it('refuses a key the caller cannot sign with', async () => {
    const res = await inject(
      '/api/auth/device-key',
      { ...keyProof(live), signature: b64url(new Uint8Array(64)) },
      live,
    );
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'bad proof' });
  });

  it('refuses something that is not a public key', async () => {
    const res = await inject(
      '/api/auth/device-key',
      { ...keyProof(live), publicKey: 'nope' },
      live,
    );
    expect(res.statusCode).toBe(400);
  });
});

// A REST call with a credential that ran out says so, in the socket's words,
// so web and desktop renew it rather than signing out.
describe('401 for an expired credential', () => {
  it('names it credential expired; anything else stays unauthenticated', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-401-'));
    try {
      const registry = Registry.load(dir);
      registry.bootstrapAccount({ keypair: account });
      const now = Math.floor(Date.now() / 1000);
      registry.upsertSurface({
        surfaceId: 'web-1',
        surfaceKind: 'web',
        label: 'Chrome',
        issuedAt: 1,
      });
      const expired = await mintSurfaceCredential({
        userPrivateKey: account.privateKey,
        surfaceId: 'web-1',
        surfaceKind: 'web',
        label: 'Chrome',
        now: now - 1000,
        expiresAt: now - 10,
      });
      const { app } = await buildAll({
        logger: false,
        registry,
        hostLink: new InProcessHostLink(),
      });
      try {
        const get = (bearer: string) =>
          app.inject({
            method: 'GET',
            url: '/api/auth/me',
            headers: { authorization: `Bearer ${bearer}` },
          });
        const res = await get(expired);
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual({ error: AUTH_CLOSE_REASONS.expired });
        const junk = await get('a.b.c');
        expect(junk.statusCode).toBe(401);
        expect(junk.json()).toEqual({ error: 'unauthenticated' });
      } finally {
        await app.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
