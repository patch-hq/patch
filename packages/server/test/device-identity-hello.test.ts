// A surface states its device identity every time it connects (spec/10 §
// Surface linking): one that was paired before devices had an identity gets its
// id and name from its next connect, unless another sign-in holds that id. Of two
// surfaces already holding the same id the newer sign-in is kept.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { CLOSE_CLIENT_TOO_OLD, CLIENT_TOO_OLD_REASON } from '@patch/wire';
import { WireTestClient } from '@patch/wire/test-client';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('device identity on connect', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-hello-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(46));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    // Paired before devices had an identity: a generic label and no deviceId.
    registry.upsertSurface({
      surfaceId: 'phone-old',
      surfaceKind: 'mobile',
      label: 'mobile',
      issuedAt: 1,
    });
    registry.upsertSurface({
      surfaceId: 'phone-new',
      surfaceKind: 'mobile',
      label: 'Fairphone 4',
      issuedAt: 2,
      deviceId: 'android-1',
    });
    const built = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (built.app.server.address() as AddressInfo).port;
    const connect = async (
      surfaceId: string,
      identity: { deviceId?: string; deviceName?: string },
    ): Promise<WireTestClient> => {
      const auth = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId,
        surfaceKind: 'mobile',
        label: 'mobile',
        now: Math.floor(Date.now() / 1000),
      });
      const client = new WireTestClient({ url: `ws://127.0.0.1:${port}/ws`, auth, ...identity });
      return client;
    };
    return { app: built.app, registry, connect };
  }

  it('an existing surface without a device id connects with one and gets its name and id', async () => {
    const h = await setup();
    try {
      const client = await h.connect('phone-old', { deviceId: 'android-2', deviceName: 'Pixel 8' });
      await client.connect();
      await client.waitFor('auth.ok');
      expect(h.registry.getSurface('phone-old')).toMatchObject({
        deviceId: 'android-2',
        label: 'Pixel 8',
      });
      expect(h.registry.getSurface('phone-old')?.revoked).toBeUndefined();
      await client.close();
    } finally {
      await h.app.close();
    }
  });

  it('an older sign-in connecting with the same device id leaves the newer one signed in', async () => {
    const h = await setup();
    try {
      const client = await h.connect('phone-old', {
        deviceId: 'android-1',
        deviceName: 'Fairphone 4',
      });
      await client.connect();
      await client.waitFor('auth.ok');
      expect(h.registry.getSurface('phone-old')?.label).toBe('Fairphone 4');
      expect(h.registry.getSurface('phone-old')?.deviceId).toBeUndefined();
      expect(h.registry.getSurface('phone-old')?.revoked).toBeUndefined();
      expect(h.registry.getSurface('phone-new')?.revoked).toBeUndefined();
      await client.close();
    } finally {
      await h.app.close();
    }
  });

  it('the newer sign-in connecting merges the older one, and sends it away if connected', async () => {
    const h = await setup();
    try {
      // Listed twice under one id, as servers before this rule could leave them.
      h.registry.upsertSurface({
        surfaceId: 'phone-old',
        surfaceKind: 'mobile',
        label: 'Fairphone 4',
        issuedAt: 1,
        deviceId: 'android-1',
      });
      const old = await h.connect('phone-old', {
        deviceId: 'android-1',
        deviceName: 'Fairphone 4',
      });
      await old.connect();
      await old.waitFor('auth.ok');
      const revoked = old.waitFor('auth.revoked');
      const mine = await h.connect('phone-new', {
        deviceId: 'android-1',
        deviceName: 'Fairphone 4',
      });
      await mine.connect();
      await mine.waitFor('auth.ok');
      await revoked;
      expect(h.registry.getSurface('phone-old')?.revoked).toBe(true);
      expect(h.registry.getSurface('phone-new')?.revoked).toBeUndefined();
      await mine.close();
    } finally {
      await h.app.close();
    }
  });

  it('a hello with no device identity is refused', async () => {
    const h = await setup();
    try {
      const client = await h.connect('phone-old', {});
      // The test client invents an identity when none is given; strip it.
      (client as unknown as { hello: Record<string, unknown> }).hello = {
        ...(client as unknown as { hello: Record<string, unknown> }).hello,
        deviceId: undefined,
        deviceName: undefined,
      };
      const closed = new Promise<{ code: number; reason: string }>((r) =>
        client.onClose((code, reason) => r({ code, reason })),
      );
      await client.connect();
      expect(await closed).toEqual({ code: CLOSE_CLIENT_TOO_OLD, reason: CLIENT_TOO_OLD_REASON });
      expect(h.registry.getSurface('phone-old')?.deviceId).toBeUndefined();
    } finally {
      await h.app.close();
    }
  });

  it('an old-bundle hello is refused, then the reloaded page hello is accepted', async () => {
    const h = await setup();
    try {
      const old = await h.connect('phone-old', {});
      (old as unknown as { hello: Record<string, unknown> }).hello = {
        ...(old as unknown as { hello: Record<string, unknown> }).hello,
        deviceId: undefined,
        deviceName: undefined,
      };
      const refused = new Promise<number>((r) => old.onClose((code) => r(code)));
      await old.connect();
      expect(await refused).toBe(CLOSE_CLIENT_TOO_OLD);
      const reloaded = await h.connect('phone-old', { deviceId: 'android-9', deviceName: 'Pixel' });
      await reloaded.connect();
      await reloaded.waitFor('auth.ok');
      await reloaded.close();
    } finally {
      await h.app.close();
    }
  });
});
