// Decisions end to end through the host: a snoozed chat on a long goal asks for a to-do list, two decisions and a
// Pad review, and the user works through them. Each step is a change to the chat's host facts, which the server's
// status and its pushes read (server/test/needs-you.test.ts covers the push side).

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { lastFacts } from './serverView.js';
import { setup } from './helpers/decisionRig.js';
import { chatAuth } from './helpers/controlDeps.js';

describe('a chat that asks for a list, decisions and a Pad review', () => {
  it('asks for a list, two decisions and a Pad review; every step is told to the server, and a restart keeps the asking', async () => {
    const t = await setup();
    try {
      await t.daemon.snooze.set(t.chatId, Date.now() + 3_600_000);
      const sent = vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      const asking = (): boolean => lastFacts(t.events, t.chatId)!.declaredQuestion;
      const open = () => t.daemon.stateEvent.build(t.chatId)!.decisions!;
      const withdraw = (ids: string[]) =>
        t.app.inject({
          method: 'POST',
          url: '/internal/decisions',
          headers: chatAuth(t.chatId),
          payload: { withdraw: ids },
        });
      const told: boolean[] = [];

      await t.post([
        {
          kind: 'todo',
          title: 'Things to do',
          items: ['Pay the postage', 'Post the parcel', 'Rebook the delivery'],
        },
        {
          kind: 'yesno',
          title: 'Reply to the supplier?',
          labels: ['Send it', "Don't send"],
        },
        {
          kind: 'text',
          title: 'Review the label designs',
          refs: [{ label: 'Label designs', pad: 'pad1' }],
        },
      ]);
      told.push(asking());
      expect(open().map((c) => c.kind)).toEqual(['todo', 'yesno', 'text']);

      const [list, reply] = open();
      const [pay, post, rebook] = list!.items!;
      await t.daemon.decisions.settle(t.chatId, list!.id, { action: 'tick', item: pay!.id });
      told.push(asking());
      expect(sent.mock.calls.at(-1)![0].message).toBe(
        '[Ticked] Pay the postage\n2 left on: Things to do',
      );

      await t.daemon.decisions.settle(t.chatId, reply!.id, {
        action: 'answer',
        picks: ['Send it'],
      });
      told.push(asking());
      expect(open().map((c) => c.kind)).toEqual(['todo', 'text']);

      await withdraw([rebook!.id]);
      told.push(asking());
      expect(open()[0]!.items!.map((i) => i.text)).toEqual(['Pay the postage', 'Post the parcel']);

      t.daemon.admission.accepted(
        {
          chatId: t.chatId,
          localId: 'pad',
          message: '[Pad]',
          source: { kind: 'pad', padId: 'pad1' },
        },
        t.daemon.chatState.require(t.chatId),
      );
      told.push(asking());
      expect(open().map((c) => c.kind)).toEqual(['todo']);

      await t.daemon.snooze.set(t.chatId, null);
      t.daemon.liveChats.reset([t.chatId]);
      t.daemon.startup.trimLiveChats();
      const restarted = new Daemon({
        hostId: 'd1',
        metaStore: createMetaStore(t.home),
        sdkBackend: createMockSdkBackend(),
        ...withAvailability(fakeAccountService()),
        emit: () => undefined,
        logger: pino({ level: 'silent' }),
        now: () => 1_700_000_000_000,
      });
      restarted.startup.hydrate();
      const holding = restarted.hostFacts.snapshot().chats.find((c) => c.chatId === t.chatId);
      expect(holding?.declaredQuestion).toBe(true);
      restarted.shutdown();

      await t.daemon.decisions.settle(t.chatId, list!.id, { action: 'tick', item: post!.id });
      told.push(asking());
      expect(open()).toEqual([]);

      expect(told).toEqual([true, true, true, true, true, false]);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });
});
