// A credential stands only against the current record of its surface or host
// (spec/10 § The record behind a credential).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrivateKey, sign } from 'node:crypto';
import {
  DEVICE_CREDENTIAL_TTL_SECONDS,
  generateUserKeypair,
  mintSurfaceCredential,
  verifySurfaceCredential,
  type UserKeypair,
} from '@patch/auth';
import { deviceKeyProofMessage, type SignInContext } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { KEY_BINDING_WINDOW_SECONDS, Registry } from '../src/registry.js';
import {
  SIGNIN_MAX_PENDING_PER_CALLER,
  SIGNIN_MAX_STORED,
  SignInRequestStore,
  signInCaller,
  TooManySignInRequestsError,
} from '../src/signin-requests.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(61));
const nowSec = (): number => Math.floor(Date.now() / 1000);

function keyProof(credential: string, device: UserKeypair) {
  const key = createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: device.privateKey, x: device.publicKey },
    format: 'jwk',
  });
  const at = nowSec();
  const message = deviceKeyProofMessage(credential, device.publicKey, at);
  return {
    publicKey: device.publicKey,
    at,
    signature: sign(null, Buffer.from(message), key).toString('base64url'),
  };
}

/** A hardware token as issued before they expired: signed by the account, with no `exp`. */
function tokenWithoutExp(surfaceId: string, surfaceKind: 'screen' | 'tv'): string {
  const part = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${part({ alg: 'EdDSA' })}.${part({
    surface_id: surfaceId,
    surface_kind: surfaceKind,
    label: surfaceId,
    sub: account.publicKey,
    iat: nowSec() - 100,
  })}`;
  const key = createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', d: account.privateKey, x: account.publicKey },
    format: 'jwk',
  });
  return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
}

describe('the record behind a credential', () => {
  let dir: string;
  let registry: Registry;
  let built: Awaited<ReturnType<typeof buildAll>>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-records-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    built = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (method: 'GET' | 'POST', url: string, credential?: string, payload?: object) =>
    built.app.inject({
      method,
      url,
      ...(credential ? { headers: { authorization: `Bearer ${credential}` } } : {}),
      ...(payload ? { payload } : {}),
    });

  const surface = async (surfaceId: string, issuedAt = nowSec(), devicePubkey?: string) => {
    registry.upsertSurface({ surfaceId, surfaceKind: 'web', label: surfaceId, issuedAt });
    return mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId,
      surfaceKind: 'web',
      label: surfaceId,
      now: issuedAt,
      ...(devicePubkey ? { surfacePubkey: devicePubkey } : {}),
    });
  };

  it('a correct signature alone is not enough: the surface needs its record', async () => {
    const stray = await mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId: 'never-registered',
      surfaceKind: 'web',
      label: 'x',
    });
    expect((await call('GET', '/api/auth/me', stray)).statusCode).toBe(401);
  });

  it('2.6: a new screen, TV or voice device token expires, and so does its record', async () => {
    const owner = await surface('owner');
    for (const kind of ['screen', 'tv', 'voice-device']) {
      const res = await call('POST', '/api/devices', owner, { label: kind, kind });
      const { token, surfaceId } = res.json() as { token: string; surfaceId: string };
      const claims = await verifySurfaceCredential(token, {
        userPublicKey: account.publicKey,
        expectAnyExp: true,
      });
      expect(claims.exp).toBe(claims.iat + DEVICE_CREDENTIAL_TTL_SECONDS);
      expect(registry.getSurface(surfaceId)?.expiresAt).toBe(claims.exp);
    }
  });

  it('2.6: an older token with no exp works until its record expires', async () => {
    registry.upsertSurface({
      surfaceId: 'tablet',
      surfaceKind: 'screen',
      label: 'tablet',
      issuedAt: nowSec() - 100,
    });
    const token = tokenWithoutExp('tablet', 'screen');
    expect((await call('GET', '/api/auth/me', token)).statusCode).toBe(200);
    const end = registry.getSurface('tablet')!.expiresAt!;
    expect(registry.surfaceCredentialRefusal({ surface_id: 'tablet', iat: end - 1 }, end)).toBe(
      'expired',
    );
  });

  it('2.6: the upgrade gives hardware already set up a full lifetime from now', () => {
    const file = join(dir, 'registry.json');
    const state = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete state['keyBindingGraceUntil'];
    state['surfaces'] = [{ surfaceId: 'tv-1', surfaceKind: 'tv', label: 'TV', issuedAt: 1 }];
    writeFileSync(file, JSON.stringify(state));
    const upgraded = Registry.load(dir);
    expect(upgraded.getSurface('tv-1')?.expiresAt).toBeGreaterThanOrEqual(
      nowSec() + DEVICE_CREDENTIAL_TTL_SECONDS - 5,
    );
    // The same start opens the grace for sign-ins from before to bind their key.
    expect(upgraded.surfaceBindAllows({ surfaceId: 'tv-1', issuedAt: 1 }, 'key', nowSec())).toBe(
      true,
    );
  });

  it('2.7: an old credential cannot bind a key of its holder’s choosing', async () => {
    const old = await surface('web-1', nowSec() - KEY_BINDING_WINDOW_SECONDS - 60);
    const thief = generateUserKeypair();
    const res = await call('POST', '/api/auth/device-key', old, keyProof(old, thief));
    expect(res.statusCode).toBe(403);
    expect(registry.getSurface('web-1')?.devicePublicKey).toBeUndefined();
  });

  it('2.7: a phone’s key is on record from pairing, and no other binds it', async () => {
    const owner = await surface('owner');
    const { nonce } = (await call('POST', '/api/auth/pair/start', owner, {})).json() as {
      nonce: string;
    };
    const phone = generateUserKeypair();
    const paired = (
      await call('POST', '/api/auth/pair/complete', undefined, {
        nonce,
        devicePublicKey: phone.publicKey,
        clientType: 'surface-mobile',
        deviceId: 'android-1',
      })
    ).json() as { credential: string; surfaceId: string };
    expect(registry.getSurface(paired.surfaceId)?.devicePublicKey).toBe(phone.publicKey);
    const res = await call(
      'POST',
      '/api/auth/device-key',
      paired.credential,
      keyProof(paired.credential, generateUserKeypair()),
    );
    expect(res.statusCode).toBe(403);
  });

  it('2.8: signing in again ends the credential from before, and not the new one', async () => {
    const old = await surface('phone-1', nowSec() - 100);
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'web',
      label: 'phone-1',
      issuedAt: nowSec() - 100,
      deviceId: 'android-1',
    });
    const owner = await surface('owner');
    const { nonce } = (await call('POST', '/api/auth/pair/start', owner, {})).json() as {
      nonce: string;
    };
    const paired = (
      await call('POST', '/api/auth/pair/complete', undefined, {
        nonce,
        devicePublicKey: generateUserKeypair().publicKey,
        clientType: 'surface-mobile',
        deviceId: 'android-1',
      })
    ).json() as { credential: string; surfaceId: string };
    expect(paired.surfaceId).toBe('phone-1');
    expect((await call('GET', '/api/auth/me', old)).statusCode).toBe(401);
    expect((await call('GET', '/api/auth/me', paired.credential)).statusCode).toBe(200);
  });

  it('2.9: a host under a surface’s id is removed as a host, and the surface stays', async () => {
    const owner = await surface('owner');
    const twin = await surface('twin');
    registry.setDaemonKey({ hostId: 'twin', publicKey: account.publicKey, issuedAt: nowSec() });
    const res = await call('POST', '/api/auth/revoke', owner, { id: 'twin', kind: 'host' });
    expect(res.statusCode).toBe(200);
    expect(registry.isHostRevoked('twin')).toBe(true);
    expect((await call('GET', '/api/auth/me', twin)).statusCode).toBe(200);
  });
});

describe('2.10: pending sign-in requests are limited per caller', () => {
  const CTX: SignInContext = { relation: 'unknown', requestedAt: 1000, note: 'test' };
  const fill = (store: SignInRequestStore, caller: string): string[] =>
    Array.from(
      { length: SIGNIN_MAX_PENDING_PER_CALLER },
      (_, i) => store.create('x', `${caller}-${i}`, CTX, caller, 1000 + i).request.id,
    );

  it('one caller at its limit does not stand in another’s way', () => {
    const store = new SignInRequestStore();
    fill(store, 'direct|203.0.113.9');
    expect(() => store.create('x', 'more', CTX, 'direct|203.0.113.9', 2000)).toThrow(
      TooManySignInRequestsError,
    );
    expect(store.create('mine', 'me', CTX, 'direct|198.51.100.1', 2000).request.id).toBeTruthy();
  });

  it('through the relay, where every device is one caller, the oldest gives way', () => {
    const store = new SignInRequestStore();
    const [oldest] = fill(store, 'relay|relay');
    const { superseded } = store.create('mine', 'me', CTX, 'relay|relay', 2000);
    expect(superseded).toEqual([oldest]);
    expect(store.pending(2000)).toHaveLength(SIGNIN_MAX_PENDING_PER_CALLER);
  });

  it('a full store refuses nobody: the heaviest caller loses its oldest', () => {
    const store = new SignInRequestStore();
    const [oldest] = fill(store, 'direct|203.0.113.9');
    for (let i = SIGNIN_MAX_PENDING_PER_CALLER; i < SIGNIN_MAX_STORED; i++) {
      store.create('x', `d${i}`, CTX, `direct|ip-${i}`, 1500);
    }
    const { superseded } = store.create('mine', 'me', CTX, 'direct|198.51.100.1', 2000);
    expect(superseded).toEqual([oldest]);
  });

  it('counts an IPv6 /64 as one caller', () => {
    expect(signInCaller('direct|2001:db8:1:2::1')).toBe(
      signInCaller('direct|2001:db8:1:2:9:8:7:6'),
    );
    expect(signInCaller('direct|2001:db8:1:3::1')).not.toBe(signInCaller('direct|2001:db8:1:2::1'));
    expect(signInCaller('direct|::ffff:203.0.113.9')).toBe('direct|::ffff:203.0.113.9');
  });
});
