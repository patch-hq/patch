// The Christmas-list case end to end through the real assembled server: a snoozed chat on a long goal that rules
// "needs you" is pushed to through its snooze, reminded until it is answered, and not told twice across a restart.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { generateUserKeypair } from '@patch/auth';
import { Registry } from '../src/registry.js';
import type { PushBackend } from '../src/notifications/router.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { buildAll } from '../src/app.js';
import { hostSnapshot } from './support/turn-facts.js';
import { goalSet } from './support/goal-set.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(7));
const GAPS = [150, 600_000];
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Pushed {
  body: string;
  data?: Record<string, string>;
}

async function server(dir: string, sent: Pushed[]) {
  const registry = Registry.load(dir);
  if (!registry.getAccount()) registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.registerPushToken({
    surfaceId: 'srf-phone',
    accountId: ACCOUNT.publicKey,
    token: 'fcm-phone-token',
    registeredAt: 1,
  });
  const link = new InProcessHostLink();
  const pushBackend: PushBackend = {
    send: async (tokens, payload) => {
      sent.push(payload as Pushed);
      return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
    },
  };
  const built = await buildAll({
    logger: false,
    registry,
    hostLink: link,
    pushBackend,
    needsYouGapsMs: GAPS,
  });
  return { built, link };
}

const SNOOZED_UNTIL = Date.now() + 3_600_000;

const waiting = (over: Record<string, unknown>): WireEvent =>
  ({
    type: 'chat.state',
    chatId: 'christmas',
    hostId: 'h1',
    activity: 'idle',
    permissionMode: 'auto',
    folder: '/p',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    name: 'Christmas shopping list',
    snoozedUntil: SNOOZED_UNTIL,
    goalSet: goalSet('needs_you'),
    ...over,
  }) as WireEvent;

/** The frames a host sends when a goal rules that the user is needed, then when they have answered. */
const needsYou = [
  hostSnapshot('christmas', { declaredQuestion: true }),
  waiting({
    snoozeShown: true,
    statusKind: 'question',
    statusDeclared: true,
    statusSummary: 'should I replan the chilli oil?',
  }),
];
const answered = [
  hostSnapshot('christmas', {}),
  waiting({ snoozeShown: false, goalSet: goalSet('working') }),
];

describe('a snoozed chat on a goal that needs the user', () => {
  it('is pushed through the snooze, reminded until answered, and not told twice across a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-needs-you-'));
    const sent: Pushed[] = [];
    const first = await server(dir, sent);
    try {
      await first.link.emit({
        type: 'chat.spawned',
        chatId: 'christmas',
        hostId: 'h1',
        folder: '/p',
        seq: 1,
        ts: 0,
      } as WireEvent);
      // The host's own push for an ask is no longer what tells the user.
      await first.link.emit({ type: 'notify', chatId: 'christmas', kind: 'ask', message: 'x' });
      for (const frame of needsYou) await first.link.emit(frame);

      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]).toMatchObject({
        body: 'Christmas shopping list: should I replan the chilli oil?',
        data: { chatId: 'christmas', kind: 'ask' },
      });
      await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 3000 });
    } finally {
      await first.built.app.close();
    }

    const before = sent.length;
    const second = await server(dir, sent);
    try {
      await second.link.emit({
        type: 'chat.spawned',
        chatId: 'christmas',
        hostId: 'h1',
        folder: '/p',
        seq: 1,
        ts: 0,
      } as WireEvent);
      for (const frame of needsYou) await second.link.emit(frame);
      await pause(300);
      expect(sent).toHaveLength(before);

      for (const frame of answered) await second.link.emit(frame);
      await pause(300);
      expect(sent).toHaveLength(before);
    } finally {
      await second.built.app.close();
    }
  });
});
