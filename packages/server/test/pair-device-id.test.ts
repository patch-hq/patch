// Pairing or signing in under another device's id (spec/10 § Surface linking)
// leaves that device's entry and sign-in alone: only its own key may take them.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('stating another device’s id', () => {
  const owner = generateUserKeypair();
  const phoneKey = generateUserKeypair().publicKey;
  let dir: string;
  let registry: Registry;
  let built: Awaited<ReturnType<typeof buildAll>>;
  let phone: { credential: string; surfaceId: string };

  const call = async (url: string, payload?: object, credential?: string) => {
    const res = await built.app.inject({
      method: payload ? 'POST' : 'GET',
      url,
      ...(credential ? { headers: { authorization: `Bearer ${credential}` } } : {}),
      ...(payload ? { payload } : {}),
    });
    return { status: res.statusCode, body: res.json() as Record<string, string> };
  };

  const pair = async (clientType: string, devicePublicKey: string, opener: string) => {
    const { nonce } = (await call('/api/auth/pair/start', { clientType }, opener)).body;
    const device = { devicePublicKey, clientType, deviceId: 'android-1', label: 'Phone' };
    const done = await call('/api/auth/pair/complete', { nonce, ...device });
    expect(done.status).toBe(200);
    return done.body as typeof phone;
  };

  const phoneStands = async () => {
    expect((await call('/api/auth/me', undefined, phone.credential)).status).toBe(200);
    expect(registry.getSurface(phone.surfaceId)).toMatchObject({
      surfaceKind: 'mobile',
      deviceId: 'android-1',
    });
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-pair-device-id-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: owner });
    built = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    registry.upsertSurface({ surfaceId: 'web', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    const opener = await mintSurfaceCredential({
      userPrivateKey: owner.privateKey,
      surfaceId: 'web',
      surfaceKind: 'web',
      label: 'web',
    });
    phone = await pair('surface-mobile', phoneKey, opener);
    // The credential's age is in whole seconds: a later pairing must be a later second to end it.
    vi.setSystemTime(Date.now() + 2000);
  });
  afterEach(async () => {
    vi.useRealTimers();
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each(['surface-voice-app', 'surface-mobile'])(
    'a %s pairing code does not take over the device’s entry or sign it out',
    async (clientType) => {
      const other = await pair(clientType, generateUserKeypair().publicKey, phone.credential);
      expect(other.surfaceId).not.toBe(phone.surfaceId);
      // Left off the new entry, or its next connect would merge the phone away as a duplicate.
      expect(registry.getSurface(other.surfaceId)?.deviceId).toBeUndefined();
      await phoneStands();
    },
  );

  it('an approved sign-in does not either', async () => {
    const asked = { clientType: 'surface-web', deviceId: 'android-1', label: 'Chrome on Mac' };
    const { id, secret } = (await call('/api/auth/signin/request', asked)).body;
    const { code } = (await call(`/api/auth/signin/${id}/approve`, {}, phone.credential)).body;
    const other = await call(`/api/auth/signin/${id}/redeem`, { secret, code });
    expect(other.status).toBe(200);
    expect(other.body['surfaceId']).not.toBe(phone.surfaceId);
    await phoneStands();
  });
});
