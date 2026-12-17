// spec/07 § Answers after hang-up — an answer a voice call was owed lands once it
// has ended, and reaches the user by the rules every other interrupt follows
// (spec/09 § Reaching the user): said on the voice device the call was on, else
// spoken (`auto-notify`) or notified (`notify`) with the chat to open.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NotifyEvent, PatchCallEvent, WireEvent } from '@patch/wire';
import { generateUserKeypair } from '@patch/auth';
import { Registry } from '../src/registry.js';
import type { PushBackend } from '../src/notifications/router.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { buildAll } from '../src/app.js';
import { deliverVoiceResult } from '../src/notifications/voice-result.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(7));
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

function deps(reach: 'notify' | 'auto-notify') {
  const notify = vi.fn<(e: NotifyEvent) => void>();
  const speak = vi.fn<(c: PatchCallEvent) => void>();
  return { notify, speak, reach: () => reach };
}

describe('deliverVoiceResult', () => {
  it('a call on a voice device is answered on that device, whatever the reach setting', () => {
    for (const reach of ['notify', 'auto-notify'] as const) {
      const d = deps(reach);
      deliverVoiceResult(
        { type: 'voice.result', chatId: 'c1', message: 'milk added', deviceId: 'kitchen' },
        d,
      );
      expect(d.notify).toHaveBeenCalledWith({
        type: 'notify',
        chatId: 'c1',
        channel: 'speakers',
        deviceId: 'kitchen',
        message: 'milk added',
      });
      expect(d.speak).not.toHaveBeenCalled();
    }
  });

  it('under auto-notify it is spoken aloud where the user is, as a speak-only line', () => {
    const d = deps('auto-notify');
    deliverVoiceResult({ type: 'voice.result', chatId: 'c1', message: 'milk added' }, d);
    expect(d.speak).toHaveBeenCalledWith({
      type: 'patch.call',
      chatId: 'c1',
      message: 'milk added',
      speakOnly: true,
    });
    expect(d.notify).not.toHaveBeenCalled();
  });

  it('under notify it is a notification for the chat, never left only in the chat', () => {
    const d = deps('notify');
    deliverVoiceResult({ type: 'voice.result', chatId: 'c1', message: 'milk added' }, d);
    expect(d.notify).toHaveBeenCalledWith({
      type: 'notify',
      chatId: 'c1',
      message: 'milk added',
      priority: 'normal',
    });
    expect(d.speak).not.toHaveBeenCalled();
  });
});

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-voice-result-'));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.registerPushToken({
    surfaceId: 'srf-phone',
    accountId: ACCOUNT.publicKey,
    token: 'fcm-phone-token',
    registeredAt: 1,
  });
  const link = new InProcessHostLink();
  const sent: Array<{ title?: string; body?: string; data?: Record<string, string> }> = [];
  const pushBackend: PushBackend = {
    send: async (tokens, payload) => {
      sent.push(payload as never);
      return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
    },
  };
  const built = await buildAll({ logger: false, registry, hostLink: link, pushBackend });
  return { built, link, sent };
}

const spawned = (chatId: string, over: Record<string, unknown> = {}): WireEvent =>
  ({
    type: 'chat.spawned',
    chatId,
    hostId: 'd1',
    folder: '/p',
    seq: 1,
    ts: 0,
    ...over,
  }) as WireEvent;

describe('voice.result through the assembled server', () => {
  it('reaches the phone as a notification that opens the chat', async () => {
    const { built, link, sent } = await harness();
    try {
      await link.emit(spawned('c1'));
      await link.emit({
        type: 'voice.result',
        chatId: 'c1',
        message: 'Milk is on the list',
      } as WireEvent);
      await settle();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.body).toContain('Milk is on the list');
      expect(sent[0]!.data).toMatchObject({ chatId: 'c1' });
    } finally {
      await built.app.close();
    }
  });

  it('a snoozed chat is silent, as it is for every other interrupt', async () => {
    const { built, link, sent } = await harness();
    try {
      await link.emit(spawned('c2'));
      await link.emit({
        type: 'chat.state',
        chatId: 'c2',
        hostId: 'd1',
        activity: 'idle',
        permissionMode: 'auto',
        folder: '/p',
        lastUpdated: 0,
        seq: 2,
        ts: 0,
        name: 'build',
        turnOrigin: 'user',
        snoozedUntil: Date.now() + 3_600_000,
      } as WireEvent);
      await link.emit({
        type: 'voice.result',
        chatId: 'c2',
        message: 'Milk is on the list',
      } as WireEvent);
      await settle();
      expect(sent).toEqual([]);
    } finally {
      await built.app.close();
    }
  });
});
