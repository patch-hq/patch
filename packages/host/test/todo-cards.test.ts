// A to-do card (spec/09 § `patch_decide`): the user ticks it item by item and each tick reaches the agent as it
// happens; the agent withdraws items or the card. Every change to the cards is a change to the chat's host facts.

import { describe, it, expect, vi } from 'vitest';
import type { HostChatFactsEvent } from '@patch/wire';
import { metaHasLiveWork } from '../src/liveChats.js';
import { createMetaStore } from '../src/meta.js';
import { AUTH, setup } from './helpers/decisionRig.js';

type Rig = Awaited<ReturnType<typeof setup>>;

async function withTodo(t: Rig, items = ['Pay the label', 'Post the parcel', 'Rebook the parcel']) {
  const { ids } = (await t.post([{ kind: 'todo', title: 'Things to do', items }])).json() as {
    ids: string[];
  };
  const view = () => t.daemon.stateEvent.build(t.chatId)!.decisions![0]!;
  const sent = vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
  const messages = () => sent.mock.calls.map(([req]) => req.message);
  return { id: ids[0]!, view, sent, messages };
}

const lastFacts = (t: Rig) =>
  t.events.filter((e): e is HostChatFactsEvent => e.type === 'host.chat_facts').at(-1)!.chats[0]!;

describe('a to-do card', () => {
  it('carries its items, and each tick tells the agent what is left', async () => {
    const t = await setup();
    try {
      const todo = await withTodo(t);
      const [a, b, c] = todo.view().items!;
      expect(todo.view().items!.map((i) => i.done)).toEqual([false, false, false]);

      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: a!.id });
      expect(todo.messages()).toEqual(['[Ticked] Pay the label\n2 left on: Things to do']);
      expect(todo.view().items!.map((i) => i.done)).toEqual([true, false, false]);
      expect(t.daemon.stateEvent.needsUser(t.chatId)).toBe(true);

      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: b!.id });
      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: c!.id });
      expect(todo.messages().at(-1)).toBe('[Ticked] Rebook the parcel\nAll done on: Things to do');
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
      expect(t.daemon.decisions.list(t.chatId)[0]).toMatchObject({ status: 'answered' });
      expect(t.daemon.stateEvent.needsUser(t.chatId)).toBe(false);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('refuses a tick of an item that is ticked or not on the card, and puts a tick back when the agent cannot hear it', async () => {
    const t = await setup();
    try {
      const todo = await withTodo(t);
      const [a] = todo.view().items!;
      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: a!.id });
      await expect(
        t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: a!.id }),
      ).rejects.toMatchObject({ code: 'decision_answer_invalid' });
      await expect(
        t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: 'nope' }),
      ).rejects.toMatchObject({ code: 'decision_answer_invalid' });

      todo.sent.mockRejectedValueOnce(new Error('queue full'));
      const [, b] = todo.view().items!;
      await expect(
        t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: b!.id }),
      ).rejects.toThrow('queue full');
      expect(todo.view().items!.map((i) => i.done)).toEqual([true, false, false]);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('a note is sent to the agent as still open, and leaves the card for the agent to withdraw', async () => {
    const t = await setup();
    try {
      const todo = await withTodo(t);
      await t.daemon.decisions.settle(t.chatId, todo.id, {
        action: 'answer',
        note: 'label is paid',
      });
      expect(todo.messages()).toEqual([
        `[Answer] Things to do\nStill open: card ${todo.id}, 3 items left. If this reply settles it, withdraw the card with patch_decisions.\nReply: label is paid`,
      ]);
      expect(todo.view().items).toHaveLength(3);
      expect(t.daemon.stateEvent.needsUser(t.chatId)).toBe(true);
      await expect(
        t.daemon.decisions.settle(t.chatId, todo.id, { action: 'answer' }),
      ).rejects.toMatchObject({ code: 'decision_answer_invalid' });
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('the agent withdraws single items, and the card once it has enough', async () => {
    const t = await setup();
    try {
      const todo = await withTodo(t);
      const [a, b] = todo.view().items!;
      const withdraw = (ids: string[]) =>
        t.app.inject({
          method: 'POST',
          url: '/internal/decisions',
          headers: AUTH,
          payload: { callerChatId: t.chatId, withdraw: ids },
        });
      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: a!.id });
      const res = await withdraw([b!.id, 'nope']);
      expect((res.json() as { notOpen: string[] }).notOpen).toEqual(['nope']);
      expect(todo.view().items!.map((i) => i.text)).toEqual(['Pay the label', 'Rebook the parcel']);

      await withdraw([todo.id]);
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
      expect(t.daemon.decisions.list(t.chatId)[0]).toMatchObject({ status: 'withdrawn' });
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('withdrawing every item that is left settles the card', async () => {
    const t = await setup();
    try {
      const todo = await withTodo(t, ['One', 'Two']);
      const [a, b] = todo.view().items!;
      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: a!.id });
      expect(t.daemon.decisions.withdraw(t.chatId, [b!.id])).toEqual([]);
      expect(t.daemon.decisions.list(t.chatId)[0]).toMatchObject({ status: 'answered' });
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });
});

describe('a Pad review', () => {
  it('is answered by the Pad being sent, and only a text card with that Pad is', async () => {
    const t = await setup();
    try {
      await t.post([
        { kind: 'text', title: 'Review the tags', refs: [{ label: 'Tags', pad: 'p1' }] },
        { kind: 'text', title: 'Review the cards', refs: [{ label: 'Cards', pad: 'p1' }] },
        { kind: 'text', title: 'Review another', refs: [{ label: 'Other', pad: 'p2' }] },
        { kind: 'yesno', title: 'Merge?', refs: [{ label: 'Tags', pad: 'p1' }] },
      ]);
      const state = t.daemon.chatState.require(t.chatId);
      t.daemon.admission.accepted(
        { chatId: t.chatId, localId: 'l1', message: '[Pad]', source: { kind: 'pad', padId: 'p1' } },
        state,
      );
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions!.map((d) => d.title)).toEqual([
        'Review another',
        'Merge?',
      ]);
      expect(t.daemon.decisions.list(t.chatId).filter((d) => d.status === 'answered')).toHaveLength(
        2,
      );
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });
});

describe('what the server reads of the cards', () => {
  it('every change to the cards is a change to the facts the server derives the status from', async () => {
    const t = await setup();
    try {
      const todo = await withTodo(t, ['One', 'Two']);
      expect(lastFacts(t).declaredQuestion).toBe(true);
      const [a, b] = todo.view().items!;
      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: a!.id });
      expect(lastFacts(t).declaredQuestion).toBe(true);
      await t.daemon.decisions.settle(t.chatId, todo.id, { action: 'tick', item: b!.id });
      expect(lastFacts(t).declaredQuestion).toBe(false);
      await t.post([{ kind: 'text', title: 'Name?' }]);
      expect(lastFacts(t).declaredQuestion).toBe(true);
      const [open] = t.daemon.stateEvent.build(t.chatId)!.decisions!;
      t.daemon.decisions.withdraw(t.chatId, [open!.id]);
      expect(lastFacts(t).declaredQuestion).toBe(false);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('a chat with an open card is live work, so a restarted host holds it from the first frame', async () => {
    const t = await setup();
    try {
      await t.post([{ kind: 'text', title: 'Name?' }]);
      const open = createMetaStore(t.home).read(t.chatId)!;
      expect(metaHasLiveWork(open)).toBe(true);
      expect(
        metaHasLiveWork({
          ...open,
          decisions: open.decisions!.map((d) => ({ ...d, status: 'answered' as const })),
        }),
      ).toBe(false);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('a question declared before questions were cards becomes a to-do card on load', async () => {
    const t = await setup();
    try {
      const state = t.daemon.chatState.require(t.chatId);
      state.declaredStatus = {
        kind: 'question',
        text: '3 things need you',
        items: ['a', 'b'],
        at: 5,
      };
      t.daemon.decisions.adoptDeclaredQuestion(t.chatId);
      t.daemon.decisions.adoptDeclaredQuestion(t.chatId);
      const [card] = t.daemon.stateEvent.build(t.chatId)!.decisions!;
      expect(card).toMatchObject({ kind: 'todo', title: '3 things need you' });
      expect(card!.items!.map((i) => i.text)).toEqual(['a', 'b']);
      expect(state.declaredStatus).toBeNull();
      expect(createMetaStore(t.home).read(t.chatId)!.declaredStatus).toBeNull();
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });
});
