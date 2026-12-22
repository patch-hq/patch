// patch_phone (experimental): the host's /internal/phone endpoint.

import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const LOCAL_KEY = 'local-secret';
const AUTH = { authorization: `Bearer ${LOCAL_KEY}` };

async function setup(experimental: boolean) {
  const home = mkdtempSync(join(tmpdir(), 'patch-phone-home-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-phone-folder-'));
  const upstream: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
  });
  const chatId = await daemon.spawner.spawn({ folder });
  const app = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon,
      jobs: new MemoryJobsStore({ now: () => 1_700_000_000_000 }),
      emitWire: (e) => upstream.push(e),
      experimentalPhoneControl: () => experimental,
    }),
  );
  return { app, chatId, upstream };
}

describe('UDS /internal/phone', () => {
  it('emits phone.control when experimental features are on', async () => {
    const { app, chatId, upstream } = await setup(true);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/phone',
        headers: AUTH,
        payload: { callerChatId: chatId, command: { kind: 'media', action: 'pause' } },
      });
      expect(res.statusCode).toBe(200);
      expect(upstream).toContainEqual({
        type: 'phone.control',
        chatId,
        command: { kind: 'media', action: 'pause' },
      });
    } finally {
      await app.close();
    }
  });

  it('refuses loudly when experimental features are off', async () => {
    const { app, chatId, upstream } = await setup(false);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/phone',
        headers: AUTH,
        payload: { callerChatId: chatId, command: { kind: 'media', action: 'pause' } },
      });
      expect(res.statusCode).toBe(403);
      expect(upstream.some((e) => e.type === 'phone.control')).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('rejects a command it does not know', async () => {
    const { app, chatId } = await setup(true);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/phone',
        headers: AUTH,
        payload: { callerChatId: chatId, command: { kind: 'media', action: 'explode' } },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
