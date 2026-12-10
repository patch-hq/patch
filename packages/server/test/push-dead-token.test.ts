// A token Expo reports dead in a receipt (spec/09 § Delivery failure): logged,
// removed, the surface marked; the same token is then refused and a fresh one
// accepted. Real registry, router and HTTP routes; only Expo is faked.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import {
  NotificationRouter,
  type PushBackend,
  type PushRejection,
} from '../src/notifications/router.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { build } from '../src/app.js';

const silent = pino({ level: 'silent' });
const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(7));
const DEAD = `ExponentPushToken[${'a'.repeat(22)}]`;

describe('a push token Expo reports dead in a receipt', () => {
  it('is removed and logged, refused on re-register, and accepted once re-minted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-dead-push-'));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: ACCOUNT });
    registry.upsertSurface({
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'Phone',
      issuedAt: 1,
    });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: ACCOUNT.privateKey,
      surfaceId: 'srf-phone',
      surfaceKind: 'mobile',
      label: 'Phone',
    });
    const app = await build({
      dataDir: dir,
      registry,
      hostLink: new InProcessHostLink(),
      jobsWatch: false,
      nowMs: () => 42,
    });
    const register = (token: string, fresh = false) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/push/register',
        headers: { authorization: `Bearer ${jwt}` },
        payload: { token, platform: 'android-expo', ...(fresh ? { fresh } : {}) },
      });
    const devices = async () =>
      (
        (
          await app.inject({
            method: 'GET',
            url: '/api/settings',
            headers: { authorization: `Bearer ${jwt}` },
          })
        ).json() as { devices: { surfaceId: string; pushDead?: { reason: string } }[] }
      ).devices;

    try {
      expect((await register(DEAD)).statusCode).toBe(200);

      const receipts: PushRejection[] = [
        { token: DEAD, reason: 'DeviceNotRegistered', permanent: true },
      ];
      const pushBackend: PushBackend = {
        send: async (tokens) => ({
          delivered: tokens.length,
          failed: [],
          permanentlyRejected: [],
          receipts: Promise.resolve(receipts),
        }),
      };
      const router = new NotificationRouter({
        logger: silent,
        registry,
        presence: new PresenceTracker(),
        connections: { sendToKind: () => 0 } as never,
        dataDir: dir,
        pushBackend,
        nowMs: () => 42,
      });
      await router.route({ type: 'notify', chatId: 'c1', channel: 'push', message: 'hello' });
      await new Promise((r) => setTimeout(r, 0));

      expect(registry.listPushTokens(ACCOUNT.publicKey)).toEqual([]);
      const logged = readFileSync(join(dir, 'undelivered.jsonl'), 'utf8').trim();
      expect(logged).toContain('srf-phone');
      expect(logged).toContain('DeviceNotRegistered');
      expect((await devices()).find((d) => d.surfaceId === 'srf-phone')?.pushDead).toEqual({
        reason: 'DeviceNotRegistered',
        at: 42,
      });

      const refused = await register(DEAD);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error: 'push_token_dead' });
      expect(registry.listPushTokens(ACCOUNT.publicKey)).toEqual([]);

      // Expo keeps the token string across a re-mint, so a fresh one may be the same string.
      expect((await register(DEAD, true)).statusCode).toBe(200);
      expect(registry.listPushTokens(ACCOUNT.publicKey)).toEqual([DEAD]);
      expect((await devices()).find((d) => d.surfaceId === 'srf-phone')?.pushDead).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('a non-permanent receipt error is logged but leaves the token in place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-dead-push-'));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: ACCOUNT });
    registry.registerPushToken({
      surfaceId: 'srf-phone',
      accountId: ACCOUNT.publicKey,
      token: DEAD,
      registeredAt: 1,
    });
    const router = new NotificationRouter({
      logger: silent,
      registry,
      presence: new PresenceTracker(),
      connections: { sendToKind: () => 0 } as never,
      dataDir: dir,
      pushBackend: {
        send: async () => ({
          delivered: 1,
          failed: [],
          permanentlyRejected: [],
          receipts: Promise.resolve([
            { token: DEAD, reason: 'MessageRateExceeded', permanent: false },
          ]),
        }),
      },
    });
    await router.route({ type: 'notify', chatId: 'c1', channel: 'push', message: 'hello' });
    await new Promise((r) => setTimeout(r, 0));
    expect(registry.listPushTokens(ACCOUNT.publicKey)).toEqual([DEAD]);
    expect(readFileSync(join(dir, 'undelivered.jsonl'), 'utf8')).toContain('MessageRateExceeded');
  });

  it('a receipts lookup that fails is logged to undelivered.jsonl', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-dead-push-'));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: ACCOUNT });
    registry.registerPushToken({
      surfaceId: 'srf-phone',
      accountId: ACCOUNT.publicKey,
      token: DEAD,
      registeredAt: 1,
    });
    const router = new NotificationRouter({
      logger: silent,
      registry,
      presence: new PresenceTracker(),
      connections: { sendToKind: () => 0 } as never,
      dataDir: dir,
      pushBackend: {
        send: async () => ({
          delivered: 1,
          failed: [],
          permanentlyRejected: [],
          receipts: Promise.reject(new Error('Expo receipts API returned 500')),
        }),
      },
    });
    await router.route({ type: 'notify', chatId: 'c1', channel: 'push', message: 'hello' });
    await new Promise((r) => setTimeout(r, 0));
    expect(readFileSync(join(dir, 'undelivered.jsonl'), 'utf8')).toContain(
      'receipts API returned 500',
    );
  });
});
