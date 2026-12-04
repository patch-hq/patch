// A device's fixed identity (spec/10 § Surface linking): signing in or pairing
// again on the same device updates its entry instead of adding one, and the
// rows made before devices had an identity are merged once.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('device identity', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-id-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function setup() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(43));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-a', surfaceKind: 'web', label: 'mac', issuedAt: 1 });
    const { app } = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    const bearer = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-a',
      surfaceKind: 'web',
      label: 'mac',
    });
    return { app, registry, auth: { authorization: `Bearer ${bearer}` } };
  }

  type Harness = Awaited<ReturnType<typeof setup>>;

  async function pair(h: Harness, deviceId: string, label: string): Promise<string> {
    const start = await h.app.inject({
      method: 'POST',
      url: '/api/auth/pair/start',
      headers: h.auth,
      payload: {},
    });
    const { nonce } = start.json() as { nonce: string };
    const done = await h.app.inject({
      method: 'POST',
      url: '/api/auth/pair/complete',
      payload: {
        nonce,
        devicePublicKey: generateUserKeypair().publicKey,
        clientType: 'surface-mobile',
        deviceId,
        label,
      },
    });
    expect(done.statusCode).toBe(200);
    return (done.json() as { surfaceId: string }).surfaceId;
  }

  it('pairing the same phone again updates its entry', async () => {
    const h = await setup();
    try {
      const first = await pair(h, 'android-1', 'Fairphone 4');
      const second = await pair(h, 'android-1', 'Fairphone 4 (renamed)');
      expect(second).toBe(first);
      const phones = h.registry.listSurfaces().filter((s) => s.surfaceKind === 'mobile');
      expect(phones).toHaveLength(1);
      expect(phones[0]).toMatchObject({ deviceId: 'android-1', label: 'Fairphone 4 (renamed)' });
    } finally {
      await h.app.close();
    }
  });

  it('a different device gets its own entry', async () => {
    const h = await setup();
    try {
      const a = await pair(h, 'android-1', 'Fairphone 4');
      const b = await pair(h, 'android-2', 'Pixel 8');
      expect(b).not.toBe(a);
    } finally {
      await h.app.close();
    }
  });

  it('a pairing with no device id (an app from before identities) is served with a fresh entry', async () => {
    const h = await setup();
    try {
      const start = await h.app.inject({
        method: 'POST',
        url: '/api/auth/pair/start',
        headers: h.auth,
        payload: {},
      });
      const { nonce } = start.json() as { nonce: string };
      const done = await h.app.inject({
        method: 'POST',
        url: '/api/auth/pair/complete',
        payload: {
          nonce,
          devicePublicKey: generateUserKeypair().publicKey,
          clientType: 'surface-mobile',
        },
      });
      expect(done.statusCode).toBe(200);
    } finally {
      await h.app.close();
    }
  });

  it('signing in again in the same browser lands on its entry', async () => {
    const h = await setup();
    try {
      const signIn = async (): Promise<string> => {
        const req = await h.app.inject({
          method: 'POST',
          url: '/api/auth/signin/request',
          payload: { clientType: 'surface-web', deviceId: 'browser-1', label: 'Chrome on Mac' },
        });
        const { id, secret } = req.json() as { id: string; secret: string };
        const approve = await h.app.inject({
          method: 'POST',
          url: `/api/auth/signin/${id}/approve`,
          headers: h.auth,
        });
        const { code } = approve.json() as { code: string };
        const redeem = await h.app.inject({
          method: 'POST',
          url: `/api/auth/signin/${id}/redeem`,
          payload: { secret, code },
        });
        return (redeem.json() as { surfaceId: string }).surfaceId;
      };
      const first = await signIn();
      expect(await signIn()).toBe(first);
      expect(
        h.registry.listSurfaces().filter((s) => s.label === 'Chrome on Mac' && !s.revoked),
      ).toHaveLength(1);
    } finally {
      await h.app.close();
    }
  });
});

describe('merging the rows made before devices had an identity', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-merge-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const seed = (): void => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(44));
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: user });
    // The same dictating device, signed in four times, and two others.
    for (const [id, at] of [
      ['chrome-1', 10],
      ['chrome-2', 30],
      ['chrome-3', 20],
    ] as const) {
      r.upsertSurface({ surfaceId: id, surfaceKind: 'web', label: 'Chrome on Mac', issuedAt: at });
    }
    r.upsertSurface({
      surfaceId: 'safari',
      surfaceKind: 'web',
      label: 'Safari on Mac',
      issuedAt: 5,
    });
    r.upsertSurface({
      surfaceId: 'kitchen',
      surfaceKind: 'voice-device',
      label: 'Kitchen',
      issuedAt: 1,
    });
    r.upsertSurface({
      surfaceId: 'kitchen-2',
      surfaceKind: 'voice-device',
      label: 'Kitchen',
      issuedAt: 2,
    });
  };

  it('keeps the newest of each name and kind, and leaves hardware alone', () => {
    seed();
    const live = Registry.load(dir)
      .listSurfaces()
      .filter((s) => s.revoked !== true)
      .map((s) => s.surfaceId)
      .sort();
    expect(live).toEqual(['chrome-2', 'kitchen', 'kitchen-2', 'safari']);
  });

  it('runs once: a duplicate that appears afterwards is not merged away on the next start', () => {
    seed();
    Registry.load(dir);
    const r = Registry.load(dir);
    r.upsertSurface({
      surfaceId: 'chrome-9',
      surfaceKind: 'web',
      label: 'Chrome on Mac',
      issuedAt: 99,
    });
    const again = Registry.load(dir);
    expect(again.getSurface('chrome-9')?.revoked).toBeUndefined();
    expect(again.getSurface('chrome-2')?.revoked).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8')).surfacesMerged).toBe(true);
  });
});

describe('when a device was last used', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-seen-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('a last-seen time that cannot be saved does not throw: it is not worth the connection', () => {
    // Called on every device heartbeat. A full disk used to throw out of the
    // socket handler and take the server down, on every reconnect.
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: generateUserKeypair(() => new Uint8Array(32).fill(46)) });
    r.upsertSurface({ surfaceId: 'p', surfaceKind: 'mobile', label: 'Phone', issuedAt: 1 });
    rmSync(dir, { recursive: true, force: true });

    const failed = r.touchSurface('p', 5_000_000);
    expect(failed).toBeInstanceOf(Error);
    // Still known for this process, and a real change to the registry still fails loudly.
    expect(r.getSurface('p')?.lastSeenAt).toBe(5_000_000);
    expect(() =>
      r.upsertSurface({ surfaceId: 'q', surfaceKind: 'web', label: 'Browser', issuedAt: 2 }),
    ).toThrow();
  });

  it('is kept to the hour, and survives the device pairing again', () => {
    const r = Registry.load(dir);
    r.bootstrapAccount({ keypair: generateUserKeypair(() => new Uint8Array(32).fill(45)) });
    r.upsertSurface({
      surfaceId: 'p',
      surfaceKind: 'mobile',
      label: 'Phone',
      issuedAt: 1,
      deviceId: 'a',
    });
    expect(r.getSurface('p')?.lastSeenAt).toBeUndefined();
    r.touchSurface('p', 1_000_000);
    r.touchSurface('p', 1_000_000 + 60_000);
    expect(r.getSurface('p')?.lastSeenAt).toBe(1_000_000);
    r.touchSurface('p', 1_000_000 + Registry.LAST_SEEN_GRAIN_MS);
    expect(r.getSurface('p')?.lastSeenAt).toBe(1_000_000 + Registry.LAST_SEEN_GRAIN_MS);
    r.upsertSurface({
      surfaceId: 'p',
      surfaceKind: 'mobile',
      label: 'Phone',
      issuedAt: 9,
      deviceId: 'a',
    });
    expect(r.getSurface('p')?.lastSeenAt).toBe(1_000_000 + Registry.LAST_SEEN_GRAIN_MS);
  });
});
