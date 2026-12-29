// priority='silent' (spec/09 § push).
//
// The level exists for things worth knowing but not worth interrupting for --
// an evening summary, a watcher's daily line. Two properties make it that
// rather than just a quieter 'normal', and both are easy to break by tidying:
//
//  1. It is NOT suppressed by an active surface. Every other non-urgent push is,
//     because the user is already looking at somewhere the chat is visible. A
//     silent push asks for nothing now; its whole value is being on the phone
//     later, so suppressing it deletes it instead of deferring it.
//  2. It carries the quiet Android channel and no sound or vibration. On
//     Android the channel is what actually decides whether a notification makes
//     a noise -- message priority only decides how promptly it is delivered --
//     so a silent push that landed on the default channel would buzz.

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

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(11));

function harness(opts: { nativeRingPhone?: boolean } = {}): {
  router: NotificationRouter;
  presence: PresenceTracker;
  sent: { tokens: string[]; payload: PushPayload }[];
  toasts: unknown[];
  accountId: string;
} {
  const dataDir = mkdtempSync(join(tmpdir(), 'silent-push-'));
  const registry = Registry.load(dataDir);
  const account = registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.registerPushToken({
    surfaceId: 'srf-phone',
    accountId: account.accountId,
    token: 'tok-1',
    registeredAt: 1,
  });
  if (opts.nativeRingPhone) {
    registry.registerPushToken({
      surfaceId: 'srf-native-phone',
      accountId: account.accountId,
      token: 'tok-new',
      registeredAt: 1,
      ringsNatively: true,
    });
  }
  const presence = new PresenceTracker();
  const sent: { tokens: string[]; payload: PushPayload }[] = [];
  const pushBackend: PushBackend = {
    async send(tokens, payload) {
      sent.push({ tokens, payload });
      return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
    },
  };
  const toasts: unknown[] = [];
  const toast = (kind: unknown, ...rest: unknown[]): number => {
    if (kind !== 'desktop') return 0;
    toasts.push(rest);
    return 1;
  };
  const router = new NotificationRouter({
    logger: pino({ level: 'silent' }),
    registry,
    presence,
    connections: {
      broadcast: () => {},
      broadcastToClientTypes: () => {},
      sendToKind: toast,
    } as never,
    dataDir,
    pushBackend,
  });
  return { router, presence, sent, toasts, accountId: account.accountId };
}

const notify = (priority: NotifyEvent['priority']): NotifyEvent => ({
  type: 'notify',
  chatId: 'chat-1',
  channel: 'push',
  message: 'the plastering has moved to tomorrow',
  ...(priority ? { priority } : {}),
});

describe('the server picks the surface, not the agent', () => {
  it('always goes to the desktop, and to the phone only when he is not at a computer', async () => {
    const away = harness();
    await away.router.route({
      type: 'notify',
      chatId: 'chat-1',
      message: 'bins',
      priority: 'normal',
    });
    expect(away.sent, 'nobody at a computer — the phone gets it too').toHaveLength(1);
    expect(away.toasts, 'the computer is sent it whether or not he is there').toHaveLength(1);

    const atDesk = harness();
    atDesk.presence.online(atDesk.accountId, 'srf-desktop', 'desktop');
    atDesk.presence.input(atDesk.accountId, 'srf-desktop', 0);
    await atDesk.router.route({
      type: 'notify',
      chatId: 'chat-1',
      message: 'bins',
      priority: 'normal',
    });
    expect(atDesk.sent, 'the toast is in front of him; a push would be a second copy').toHaveLength(
      0,
    );
    expect(atDesk.toasts).toHaveLength(1);
  });

  // spec/09 § Reaching the user — urgent goes through regardless of presence,
  // to the computer and the phone both.
  it('sends urgent to the phone and the computer both when he is at a computer', async () => {
    const h = harness();
    h.presence.online(h.accountId, 'srf-desktop', 'surface-desktop');
    h.presence.heartbeat(h.accountId, 'srf-desktop', Date.now());
    await h.router.route({
      type: 'notify',
      chatId: 'chat-1',
      message: 'the train goes in 6 minutes',
      priority: 'urgent',
    });
    expect(h.sent, 'urgent is never held back for presence').toHaveLength(1);
    expect(h.toasts, 'and the computer gets the toast too').toHaveLength(1);
  });

  it('gives an urgent push the urgent sound, a question its own, and nothing else a special one', async () => {
    const urgent = harness();
    await urgent.router.route(notify('urgent'));
    expect(urgent.sent[0]?.payload.sound).toBe('urgent');

    const normal = harness();
    await normal.router.route(notify('normal'));
    expect(normal.sent[0]?.payload.sound).toBeUndefined();

    const ask = harness();
    await ask.router.route({ ...notify('normal'), kind: 'ask' });
    expect(ask.sent[0]?.payload.sound).toBe('question');

    const call = harness();
    await call.router.route({ ...notify('urgent'), kind: 'call', callId: 'call-1' });
    expect(call.sent[0]?.payload.sound, 'a ring keeps its own sound').toBeUndefined();
  });
});

describe('the rung travels with the push', () => {
  it('carries priority in the data so the phone can apply its own on-screen rule', async () => {
    for (const priority of ['silent', 'normal', 'urgent'] as const) {
      const h = harness();
      await h.router.route(notify(priority));
      expect(h.sent[0]?.payload.data).toMatchObject({ priority });
    }
    const h = harness();
    await h.router.route({ ...notify(undefined), kind: 'message' });
    expect(h.sent[0]?.payload.data).not.toHaveProperty('priority');
  });
});

describe('priority=silent', () => {
  it('is routed like normal: to the computer when the user is at one, else the phone', async () => {
    for (const priority of ['normal', 'silent'] as const) {
      const event: NotifyEvent = { type: 'notify', chatId: 'chat-1', message: 'm', priority };
      const atDesk = harness();
      atDesk.presence.online(atDesk.accountId, 'srf-desktop', 'desktop');
      atDesk.presence.input(atDesk.accountId, 'srf-desktop', 0);
      await atDesk.router.route(event);
      expect(atDesk.toasts, `${priority} at a computer is a toast`).toHaveLength(1);
      expect(atDesk.sent, `${priority} at a computer is not pushed`).toHaveLength(0);

      const away = harness();
      await away.router.route(event);
      expect(away.sent, `${priority} away from a computer is a push`).toHaveLength(1);
    }
  });

  it('carries the quiet channel, no sound and no vibration', async () => {
    const h = harness();
    await h.router.route(notify('silent'));
    expect(h.sent[0]?.payload.silent).toBe(true);
    expect(h.sent[0]?.payload.urgent).toBe(false);
  });

  it('leaves normal and urgent as they were', async () => {
    const h = harness();
    await h.router.route(notify('normal'));
    await h.router.route(notify('urgent'));
    expect(h.sent[0]?.payload.silent).toBe(false);
    expect(h.sent[0]?.payload.urgent).toBe(false);
    expect(h.sent[1]?.payload.urgent).toBe(true);
    expect(h.sent[1]?.payload.silent).toBe(false);
  });
});

// An agent's call rings natively on a phone that can (spec/09 § `patch_call`):
// such a phone says so when it registers and is sent the ring as data only; a
// phone that predates it keeps the visible push.
describe('an agent call push', () => {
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

  it('goes data only to a phone that rings natively, with what it would have shown, and visible to the rest', async () => {
    const { router, sent } = harness({ nativeRingPhone: true });
    await router.route(call());
    const native = sent.find((s) => s.tokens.includes('tok-new'))!;
    const visible = sent.find((s) => s.tokens.includes('tok-1'))!;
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
    expect(visible.tokens).toEqual(['tok-1']);
    expect(visible.payload.dataOnly).toBeUndefined();
    expect(visible.payload.title).toBe('Patch is calling');
  });

  it('to be answered on its own wakes a closed phone too, which is not told to answer', async () => {
    const { router, sent } = harness({ nativeRingPhone: true });
    await router.route(call({ autoAnswer: true }));
    const native = sent.find((s) => s.tokens.includes('tok-new'))!;
    expect(native.payload.dataOnly).toBe(true);
    expect(native.payload.data).not.toHaveProperty('autoAnswer');
    const visible = sent.find((s) => s.tokens.includes('tok-1'))!;
    expect(visible.payload.data).toMatchObject({ autoAnswer: 'true' });
  });

  it('anything that is not a call stays visible everywhere', async () => {
    const { router, sent } = harness({ nativeRingPhone: true });
    await router.route(call({ kind: 'ask', callId: undefined }));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.dataOnly).toBeUndefined();
    expect(sent[0]!.tokens.sort()).toEqual(['tok-1', 'tok-new']);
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
