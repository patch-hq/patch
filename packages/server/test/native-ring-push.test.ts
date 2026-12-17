// An agent's call rings natively on a phone that can (spec/09 § `patch_call`): Android
// draws a push that has a notification itself, so the app's receiver never runs.
// Such a phone says so when it registers, and is sent the ring as data only; a
// phone that predates it keeps the visible push.

import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { NotifyEvent } from '@patch/wire';
import { generateUserKeypair } from '@patch/auth';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { NotificationRouter, type PushBackend } from '../src/notifications/router.js';
import type { PushPayload } from '../src/notifications/policy.js';
import { ExpoPushBackend } from '../src/notifications/expo.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(21));

function harness() {
  const dataDir = mkdtempSync(join(tmpdir(), 'native-ring-'));
  const registry = Registry.load(dataDir);
  const account = registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.registerPushToken({
    surfaceId: 'new-phone',
    accountId: account.accountId,
    token: 'tok-new',
    registeredAt: 1,
    ringsNatively: true,
  });
  registry.registerPushToken({
    surfaceId: 'old-phone',
    accountId: account.accountId,
    token: 'tok-old',
    registeredAt: 1,
  });
  const sent: { tokens: string[]; payload: PushPayload }[] = [];
  const pushBackend: PushBackend = {
    async send(tokens, payload) {
      sent.push({ tokens, payload });
      return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
    },
  };
  const router = new NotificationRouter({
    logger: pino({ level: 'silent' }),
    registry,
    presence: new PresenceTracker(),
    connections: {
      broadcast: () => {},
      broadcastToClientTypes: () => {},
      sendToKind: () => 0,
    } as never,
    dataDir,
    pushBackend,
  });
  return { router, sent, registry };
}

const call = (over: Partial<NotifyEvent> = {}): NotifyEvent => ({
  type: 'notify',
  chatId: 'chat-1',
  channel: 'push',
  kind: 'call',
  callId: 'call-1',
  callerName: 'Build watcher',
  message: 'The build is done',
  ...over,
});

describe('an agent call push', () => {
  it('goes data only to a phone that rings natively, with what it would have shown, and visible to the rest', async () => {
    const { router, sent } = harness();
    await router.route(call());
    const native = sent.find((s) => s.tokens.includes('tok-new'))!;
    const visible = sent.find((s) => s.tokens.includes('tok-old'))!;
    expect(native.tokens).toEqual(['tok-new']);
    expect(native.payload.dataOnly).toBe(true);
    expect(native.payload.data).toMatchObject({
      kind: 'call',
      callId: 'call-1',
      chatId: 'chat-1',
      callerName: 'Build watcher',
      title: 'Patch is calling',
      reason: 'The build is done',
    });
    expect(visible.tokens).toEqual(['tok-old']);
    expect(visible.payload.dataOnly).toBeUndefined();
    expect(visible.payload.title).toBe('Patch is calling');
  });

  it('answered on its own, and anything that is not a call, stays visible everywhere', async () => {
    const { router, sent } = harness();
    await router.route(call({ autoAnswer: true }));
    await router.route(call({ kind: 'ask', callId: undefined }));
    for (const s of sent) {
      expect(s.payload.dataOnly).toBeUndefined();
      expect(s.tokens.sort()).toEqual(['tok-new', 'tok-old']);
    }
  });

  it('is sent to Expo with no title, body or channel, so nothing is drawn', async () => {
    const bodies: unknown[] = [];
    const backend = new ExpoPushBackend({
      fetchImpl: (async (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ data: [{ status: 'ok', id: 'r1' }] }));
      }) as never,
      receiptDelayMs: 1_000_000,
    } as never);
    await backend.send(['tok-new'], {
      title: 'Patch is calling',
      body: 'x',
      data: { kind: 'call', callId: 'c' },
      dataOnly: true,
    });
    expect(bodies[0]).toEqual([
      { to: 'tok-new', data: { kind: 'call', callId: 'c' }, priority: 'high' },
    ]);
  });
});
