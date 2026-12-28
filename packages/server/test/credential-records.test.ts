// A credential stands only against the current record of its surface or host
// (spec/10 § The record behind a credential).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import pino from 'pino';
import { createPrivateKey, sign } from 'node:crypto';
import { generateUserKeypair, mintSurfaceCredential, type UserKeypair } from '@patch/auth';
import { deviceKeyProofMessage, type SignInContext } from '@patch/wire';
import { buildAll } from '../src/app.js';
import { AudioSessionRouter, registerAudioRelayRoute } from '../src/audio-relay.js';
import { makeRefuseAway } from '../src/host-away-refusal.js';
import { registerEdge } from '../src/edge/index.js';
import {
  KEY_BINDING_GRACE_FILE,
  KEY_BINDING_WINDOW_SECONDS,
  SURFACE_CREDENTIALS_FILE,
  Registry,
} from '../src/registry.js';
import { SERVER_ENTRIES } from '../src/account-data.js';
import {
  SIGNIN_MAX_PENDING_PER_CALLER,
  SIGNIN_MAX_PENDING_RELAYED,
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

  it('removing a connected device cuts it off at once', async () => {
    const owner = await surface('owner');
    const added = await call('POST', '/api/devices', owner, { label: 'TV', kind: 'tv' });
    const { token, surfaceId } = added.json() as { token: string; surfaceId: string };
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = built.app.server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/device/control`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
    await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('open', resolve);
    });
    ws.send(JSON.stringify({ type: 'hello', deviceId: surfaceId, fwVersion: '1', muted: false }));
    // The first frame back says the server has taken the hello.
    await new Promise((resolve) => ws.once('message', resolve));
    await call('POST', '/api/auth/revoke', owner, { id: surfaceId });
    // Well inside the minute the periodic sweep would take.
    expect(await closed).toBe(4401);
  });

  it('2.7: the upgrade gives sign-ins from before a grace to bind their key', () => {
    const file = join(dir, 'registry.json');
    const state = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    rmSync(join(dir, KEY_BINDING_GRACE_FILE), { force: true });
    rmSync(join(dir, SURFACE_CREDENTIALS_FILE), { force: true });
    state['surfaces'] = [{ surfaceId: 'web-0', surfaceKind: 'web', label: 'w', issuedAt: 1 }];
    writeFileSync(file, JSON.stringify(state));
    const upgraded = Registry.load(dir);
    expect(upgraded.surfaceBindAllows({ surfaceId: 'web-0', issuedAt: 1 }, 'k', nowSec())).toBe(
      true,
    );
  });

  it('2.7: an old credential cannot bind a key of its holder’s choosing', async () => {
    const old = await surface('web-1', nowSec() - KEY_BINDING_WINDOW_SECONDS - 60);
    const thief = generateUserKeypair();
    const res = await call('POST', '/api/auth/device-key', old, keyProof(old, thief));
    expect(res.statusCode).toBe(403);
    expect(registry.getSurfaceCredentials('web-1')?.devicePublicKey).toBeUndefined();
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
    expect(registry.getSurfaceCredentials(paired.surfaceId)?.devicePublicKey).toBe(phone.publicKey);
    const res = await call(
      'POST',
      '/api/auth/device-key',
      paired.credential,
      keyProof(paired.credential, generateUserKeypair()),
    );
    expect(res.statusCode).toBe(403);
  });

  it('2.8: pairing again ends the credential from before, and not the new one', async () => {
    const old = await surface('phone-1', nowSec() - 100);
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'web',
      label: 'phone-1',
      issuedAt: nowSec() - 100,
      deviceId: 'android-1',
    });
    const { publicKey } = generateUserKeypair();
    registry.recordSurfaceKey('phone-1', publicKey);
    const owner = await surface('owner');
    const { nonce } = (await call('POST', '/api/auth/pair/start', owner, {})).json() as {
      nonce: string;
    };
    const paired = (
      await call('POST', '/api/auth/pair/complete', undefined, {
        nonce,
        devicePublicKey: publicKey,
        clientType: 'surface-mobile',
        deviceId: 'android-1',
      })
    ).json() as { credential: string; surfaceId: string };
    expect(paired.surfaceId).toBe('phone-1');
    expect((await call('GET', '/api/auth/me', old)).statusCode).toBe(401);
    expect((await call('GET', '/api/auth/me', paired.credential)).statusCode).toBe(200);
  });

  it('rollback: the registry an older server reads gains no field', () => {
    const row = { surfaceId: 'web-2', surfaceKind: 'web', label: 'w', issuedAt: 5 } as const;
    registry.pairSurface({ ...row, devicePublicKey: 'k' });
    const stored = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')) as {
      surfaces: unknown[];
    };
    expect(stored.surfaces).toContainEqual(row);
    const again = Registry.load(dir);
    expect(again.surfaceCredentialRefusal({ surface_id: 'web-2', iat: 4 })).toBe('superseded');
    expect(again.surfaceKeyAllows('web-2', 'another')).toBe(false);
    expect(SERVER_ENTRIES).toContain(SURFACE_CREDENTIALS_FILE);
    expect(SERVER_ENTRIES).toContain(KEY_BINDING_GRACE_FILE);
  });

  it('2.8: a missing or unreadable credentials file stops the server', () => {
    const file = join(dir, SURFACE_CREDENTIALS_FILE);
    writeFileSync(file, '{');
    expect(() => Registry.load(dir)).toThrow();
    rmSync(file);
    expect(() => Registry.load(dir)).toThrow(/is missing/);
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

describe('removing a device ends its calls', () => {
  it('closes the open audio socket and forgets the session', async () => {
    const app = Fastify();
    await app.register(websocket);
    await registerEdge(app);
    const router = new AudioSessionRouter();
    router.record('s1', 'host-1', 'speaker');
    const hostLink = new InProcessHostLink();
    hostLink.setHostId('host-1');
    const calls = registerAudioRelayRoute(app, {
      logger: pino({ level: 'silent' }),
      router,
      hostLink,
      refuseAway: makeRefuseAway({ hostLabel: (id) => id }, { hostAwayKind: () => 'offline' }),
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/audio/s1`);
    const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)));
    await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('open', resolve);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    calls.end('speaker');
    expect(await closed).toBe(1008);
    expect(router.hostFor('s1')).toBeUndefined();
    await app.close();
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

  it('one relayed device at its limit does not end another’s request', () => {
    const store = new SignInRequestStore();
    const mine = store.create('mine', 'me', CTX, 'relay|relay|a', 900).request;
    fill(store, 'relay|relay|b');
    expect(() => store.create('x', 'more', CTX, 'relay|relay|b', 2000)).toThrow(
      TooManySignInRequestsError,
    );
    expect(store.pending(2000).map((r) => r.id)).toContain(mine.id);
  });

  it('relayed devices together hold a bounded number, and the heaviest loses its oldest', () => {
    const store = new SignInRequestStore();
    const direct = store.create('d', 'd', CTX, 'direct|203.0.113.9', 800).request;
    const [oldest] = fill(store, 'relay|relay|heavy');
    for (let i = SIGNIN_MAX_PENDING_PER_CALLER; i < SIGNIN_MAX_PENDING_RELAYED; i++) {
      store.create('x', `r${i}`, CTX, `relay|relay|id-${i}`, 1500);
    }
    const { superseded } = store.create('mine', 'me', CTX, 'relay|relay|me', 2000);
    expect(superseded).toEqual([oldest]);
    expect(store.pending(2000)).toHaveLength(SIGNIN_MAX_PENDING_RELAYED + 1);
    expect(store.pending(2000).map((r) => r.id)).toContain(direct.id);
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
