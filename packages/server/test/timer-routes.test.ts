// Timers over REST and push (spec/16 § Timers and alarms): the apps drive the
// same store the voice and the agents use, and a timer going off wakes the
// phones that hold no live connection.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import type { PushPayload } from '../src/notifications/policy.js';
import type { PushBackend } from '../src/notifications/router.js';

describe('timer routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-timer-routes-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('needs a credential; sets, pauses and cancels; pushes the ring to phones', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(22));
    const registry = Registry.load(dir);
    const account = registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'srf-t',
      surfaceKind: 'mobile',
      label: 'phone',
      issuedAt: 1,
    });
    registry.registerPushToken({
      accountId: account.accountId,
      surfaceId: 'srf-t',
      token: 'ExponentPushToken[abc]',
      registeredAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-t',
      surfaceKind: 'mobile',
      label: 'phone',
    });
    const pushes: PushPayload[] = [];
    const pushBackend: PushBackend = {
      send: async (_tokens, payload) => {
        pushes.push(payload);
        return { delivered: 1, failed: [], permanentlyRejected: [] };
      },
    };
    const built = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
      pushBackend,
    });
    const auth = { authorization: `Bearer ${jwt}` };
    try {
      expect(
        (await built.app.inject({ method: 'POST', url: '/api/timers', payload: {} })).statusCode,
      ).toBe(401);
      const set = await built.app.inject({
        method: 'POST',
        url: '/api/timers',
        headers: auth,
        payload: { action: 'set', seconds: 0.05, label: 'tea' },
      });
      expect(set.statusCode).toBe(200);
      const refused = await built.app.inject({
        method: 'POST',
        url: '/api/timers',
        headers: auth,
        payload: { action: 'update', timer: 'coffee', paused: true },
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error).toContain('No timer matches');
      await new Promise((r) => setTimeout(r, 150));
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatchObject({
        title: 'Timer',
        body: 'tea is done',
        urgent: true,
        data: { kind: 'timer' },
        sound: 'timer',
      });
      const stop = await built.app.inject({
        method: 'POST',
        url: '/api/timers',
        headers: auth,
        payload: { action: 'cancel', timer: 'tea' },
      });
      expect(stop.statusCode).toBe(200);
    } finally {
      await built.app.close();
    }
  });

  it('rings a phone that rings timers natively until the timer stops, and an older phone once', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(24));
    const registry = Registry.load(dir);
    const account = registry.bootstrapAccount({ keypair: user });
    for (const [surfaceId, ringsTimers] of [
      ['srf-new', true],
      ['srf-old', false],
    ] as const) {
      registry.upsertSurface({ surfaceId, surfaceKind: 'mobile', label: surfaceId, issuedAt: 1 });
      registry.registerPushToken({
        accountId: account.accountId,
        surfaceId,
        token: `ExponentPushToken[${surfaceId}]`,
        registeredAt: 1,
        ringsTimers,
      });
    }
    registry.upsertSurface({
      surfaceId: 'srf-new',
      surfaceKind: 'mobile',
      label: 'srf-new',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-new',
      surfaceKind: 'mobile',
      label: 'srf-new',
    });
    const pushes: { tokens: string[]; payload: PushPayload }[] = [];
    const pushBackend: PushBackend = {
      send: async (tokens, payload) => {
        pushes.push({ tokens, payload });
        return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
      },
    };
    const built = await buildAll({
      logger: false,
      registry,
      hostLink: new InProcessHostLink(),
      pushBackend,
    });
    const post = (payload: object) =>
      built.app.inject({
        method: 'POST',
        url: '/api/timers',
        headers: { authorization: `Bearer ${jwt}` },
        payload,
      });
    try {
      expect((await post({ action: 'set', seconds: 0.05, label: 'eggs' })).statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 150));
      const ring = (token: string) => pushes.find((p) => p.tokens.includes(token))?.payload;
      expect(ring('ExponentPushToken[srf-new]')).toMatchObject({
        dataOnly: true,
        data: { kind: 'timer', title: 'Timer', body: 'eggs is done' },
      });
      expect(ring('ExponentPushToken[srf-old]')).toMatchObject({
        sound: 'timer',
        data: { kind: 'timer' },
      });
      expect(ring('ExponentPushToken[srf-old]')?.dataOnly).toBeUndefined();
      const timerId = ring('ExponentPushToken[srf-new]')?.data?.['timerId'];
      expect((await post({ action: 'cancel', timer: 'eggs' })).statusCode).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      const ended = pushes.filter((p) => p.payload.data?.['kind'] === 'timer_ended');
      expect(ended).toEqual([
        {
          tokens: ['ExponentPushToken[srf-new]'],
          payload: expect.objectContaining({
            dataOnly: true,
            data: { kind: 'timer_ended', timerId },
          }),
        },
      ]);
    } finally {
      await built.app.close();
    }
  });

  it('a screen drives timers with its device token, which has no expiry; another surface without one is refused', async () => {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(23));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({
      surfaceId: 'scr-1',
      surfaceKind: 'screen',
      label: 'Kitchen',
      issuedAt: 1,
    });
    const screen = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'scr-1',
      surfaceKind: 'screen',
      label: 'Kitchen',
    });
    const built = await buildAll({ logger: false, registry, hostLink: new InProcessHostLink() });
    const post = (token: string, payload: object) =>
      built.app.inject({
        method: 'POST',
        url: '/api/timers',
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
    try {
      expect((await post(screen, { action: 'set', seconds: 60, label: 'pasta' })).statusCode).toBe(
        200,
      );
      expect(
        (await post(screen, { action: 'update', timer: 'pasta', addSeconds: 60 })).statusCode,
      ).toBe(200);
      registry.revokeSurface('scr-1');
      expect((await post(screen, { action: 'list' })).statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });
});
