// Answering a decision card from a surface (spec/09 § `patch_decide`): one send path through the outbox, the cards shown are
// the open ones less those with an answer waiting, and the deck moves on as the host settles cards.

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { OutboxFile } from '@patch/outbox';
import type { DecisionView, WireEvent } from '@patch/wire';
import {
  currentCard,
  deckOpen,
  discardChange,
  observeDelivery,
  outbox,
  refusedState,
  sendAgain,
  sendDecisionAnswer,
  shownCards,
  useChatStore,
  useDeckStore,
  usePresenceStore,
  visibleCards,
} from '../src/index.js';
import { memory, wire } from './memory.js';

const card = (id: string, over: Partial<DecisionView> = {}): DecisionView => ({
  id,
  kind: 'choice',
  title: `Card ${id}`,
  options: ['A', 'B'],
  createdAt: 1,
  ...over,
});
const cards = (...ids: string[]) => ids.map((id) => card(id));
const ids = (list: readonly DecisionView[]) => list.map((c) => c.id);

const deck = () => useDeckStore.getState();
const held = (chatId = 'c1') => deck().decks[chatId];

function seed(...open: DecisionView[]): void {
  useChatStore.setState({
    chats: { c1: { chatId: 'c1', decisions: open } as never },
    timelines: {},
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  usePresenceStore.setState({ connection: 'connected', hostOnline: true });
  memory.clear();
  for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
  useDeckStore.setState(useDeckStore.getInitialState(), true);
});
afterEach(() => vi.useRealTimers());

describe('the cards shown', () => {
  it('are the open ones less those an unconfirmed message answers, unless it did not go', () => {
    const open = cards('a', 'b', 'c');
    const entry = (localId: string, decisionId: string) => ({ localId, answers: { decisionId } });
    const timeline = [
      entry('l1', 'a'),
      entry('l2', 'b'),
      { localId: 'l3' },
      { answers: { decisionId: 'c' } },
    ];
    expect(ids(visibleCards(open, timeline, () => false))).toEqual(['c']);
    expect(ids(visibleCards(open, timeline, (l) => l === 'l2'))).toEqual(['b', 'c']);
    expect(ids(visibleCards(open, [], () => false))).toEqual(['a', 'b', 'c']);
  });
});

describe('sending an answer', () => {
  it('goes through the outbox as a message that names its card, and the card leaves the dock at once', async () => {
    seed(...cards('a', 'b'));
    deck().received('c1', shownCards('c1'), false);
    const card_ = shownCards('c1')[0]!;
    const localId = (await sendDecisionAnswer('c1', card_, { text: ' why ', picks: ['A'] }))!;
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent).toMatchObject([
      {
        type: 'chat.input',
        chatId: 'c1',
        message: 'why',
        localId,
        answers: { decisionId: 'a', picks: ['A'] },
      },
    ]);
    expect(ids(shownCards('c1'))).toEqual(['b']);
    expect(held()?.currentId).toBe('b');
  });

  it('keeps the card down through the server’s ack, until the host’s own message lands', async () => {
    seed(...cards('a'));
    const localId = (await sendDecisionAnswer('c1', card('a'), { text: '', picks: ['A'] }))!;
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    expect(outbox.list()).toEqual([]);
    expect(shownCards('c1')).toEqual([]);
    useChatStore.getState().applyEvents([
      {
        type: 'chat.message',
        chatId: 'c1',
        seq: 1,
        role: 'user',
        content: '[Decision] Card a\nAnswer: A',
        localId,
      } as WireEvent,
    ]);
    expect(useChatStore.getState().timelines['c1']?.[0]).not.toHaveProperty('answers');
  });

  it('brings the card back with its message when the answer was refused, and moves no further', async () => {
    seed(...cards('a'));
    const localId = (await sendDecisionAnswer('c1', card('a'), { text: 'x' }, []))!;
    expect(shownCards('c1')).toEqual([]);
    observeDelivery({
      type: 'chat.error',
      chatId: 'c1',
      rejectedLocalId: localId,
      error: { code: 'decision_not_open', message: 'That decision is already answered' },
    } as WireEvent);
    expect(outbox.get('c1', localId)).toMatchObject({ failure: { message: expect.any(String) } });
    expect(ids(shownCards('c1'))).toEqual(['a']);
  });

  it('brings the card back when a queued answer is cancelled', async () => {
    seed(...cards('a'));
    const localId = (await sendDecisionAnswer('c1', card('a'), { text: '', picks: ['A'] }))!;
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    useChatStore.getState().removeLocalMessage('c1', localId);
    expect(ids(shownCards('c1'))).toEqual(['a']);
  });

  it('carries files, and a file alone answers a choice as none of the options', async () => {
    seed(...cards('a'));
    const file: OutboxFile = {
      key: 'k1',
      name: 'a.png',
      mimeType: 'image/png',
      kind: 'image',
      ref: { id: 'k1', name: 'a.png', mimeType: 'image/png', kind: 'image' },
    };
    await sendDecisionAnswer('c1', card('a'), { text: '' }, [file]);
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent[0]).toMatchObject({
      answers: { decisionId: 'a' },
      attachments: [{ id: 'k1' }],
    });
  });

  it('takes the place of an answer to the same card that did not go, and goes itself', async () => {
    seed(...cards('a', 'b'));
    usePresenceStore.setState({ connection: 'disconnected' });
    const red = (await sendDecisionAnswer('c1', card('a'), { text: '', picks: ['A'] }))!;
    const other = (await sendDecisionAnswer('c1', card('b'), { text: '', picks: ['A'] }))!;
    outbox.refuse('c1', red, 'x');
    expect(ids(shownCards('c1'))).toEqual(['a']);
    const blue = (await sendDecisionAnswer('c1', card('a'), { text: '', picks: ['B'] }))!;
    expect(outbox.get('c1', red)).toBeUndefined();
    expect(outbox.turns().map((e) => e.localId)).toEqual(expect.arrayContaining([other, blue]));
    const shown = useChatStore.getState().timelines['c1']!.map((e) => e.localId);
    expect(shown).toEqual([other, blue]);
    expect(outbox.ahead('c1', blue).map((e) => e.localId)).toEqual([other]);
  });

  it('leaves alone an earlier answer sent again as the new one is stored', async () => {
    seed(...cards('a'));
    const red = (await sendDecisionAnswer('c1', card('a'), { text: '', picks: ['A'] }))!;
    outbox.refuse('c1', red, 'x');
    const blue = sendDecisionAnswer('c1', card('a'), { text: '', picks: ['B'] });
    sendAgain('c1', red);
    await blue;
    expect(outbox.get('c1', red)).toBeDefined();
  });

  it('refuses to send what the rules do not allow, rather than send it', async () => {
    seed(...cards('a'));
    await expect(sendDecisionAnswer('c1', card('a'), { text: '' })).rejects.toThrow();
    expect(outbox.list()).toEqual([]);
  });
});

describe('a refusal that comes after the server took the answer', () => {
  const refusal = (localId: string, seq?: number) =>
    ({
      type: 'chat.error',
      chatId: 'c1',
      rejectedLocalId: localId,
      ...(seq === undefined ? {} : { seq }),
      error: { code: 'decision_not_open', message: 'That decision is already answered' },
    }) as WireEvent;
  const echo = (localId = 'l1') =>
    useChatStore.getState().timelines['c1']?.find((e) => e.localId === localId);

  async function sent(): Promise<string> {
    seed(...cards('a'));
    const localId = (await sendDecisionAnswer('c1', card('a'), { text: 'x' }))!;
    await vi.advanceTimersByTimeAsync(0);
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    return localId;
  }

  it.each([undefined, 9])(
    'settles the sent message as not sent, with its reason, and brings the card back (seq %s)',
    async (seq) => {
      const localId = await sent();
      expect(shownCards('c1')).toEqual([]);
      const take = observeDelivery(refusal(localId, seq));
      if (take !== false) useChatStore.getState().applyEvents([refusal(localId, seq)]);
      expect(ids(shownCards('c1'))).toEqual(['a']);
      expect(echo(localId)).toMatchObject({
        content: 'x',
        refused: { code: 'decision_not_open' },
      });
      const timeline = useChatStore.getState().timelines['c1']!;
      expect(timeline.filter((e) => e.kind === 'error')).toEqual([]);
      expect(refusedState(echo(localId)!.refused!)).toMatchObject({
        phase: 'notSent',
        line: expect.stringMatching(/^Not sent: /),
        detail: expect.stringContaining('decision_not_open'),
      });
    },
  );

  it('does the same for a message another device sent, whichever order the announcements came in', () => {
    seed(...cards('a'));
    const queued = {
      type: 'chat.queued',
      chatId: 'c1',
      localId: 'l9',
      message: 'x',
      queueSeq: 1,
      answers: { decisionId: 'a' },
    } as WireEvent;
    useChatStore.getState().applyEvents([queued]);
    expect(shownCards('c1')).toEqual([]);
    useChatStore.getState().applyEvents([refusal('l9', 9), queued]);
    expect(ids(shownCards('c1'))).toEqual(['a']);
    expect(echo('l9')).toMatchObject({ refused: {}, queued: false });
  });

  it('leaves no entry after a reload, which replays the refusal alone, and the card is up', () => {
    seed(...cards('a'));
    useChatStore.getState().applyEvents([refusal('l9', 9)]);
    expect(ids(shownCards('c1'))).toEqual(['a']);
    expect(echo('l9')).toBeUndefined();
  });

  it('sends the message again under a new id with its card, and takes the refused one away', async () => {
    const localId = await sent();
    useChatStore.getState().applyEvents([refusal(localId, 9)]);
    wire.sent = [];
    sendAgain('c1', localId);
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent).toMatchObject([
      { type: 'chat.input', message: 'x', answers: { decisionId: 'a' } },
    ]);
    const again = (wire.sent[0] as { localId: string }).localId;
    expect(again).not.toBe(localId);
    expect(echo(localId)).toBeUndefined();
    expect(echo(again)).toMatchObject({ answers: { decisionId: 'a' } });
    expect(shownCards('c1')).toEqual([]);
  });

  it('goes again as an ordinary message once its card was settled elsewhere', async () => {
    seed(...cards('a'));
    const typed = { text: 'by Friday', picks: ['A'] };
    const localId = (await sendDecisionAnswer('c1', card('a'), typed))!;
    await vi.advanceTimersByTimeAsync(0);
    observeDelivery({ type: 'chat.input_ack', chatId: 'c1', localId } as WireEvent);
    useChatStore.getState().applyEvents([refusal(localId, 9)]);
    useChatStore.setState({ chats: { c1: { chatId: 'c1', decisions: [] } as never } });
    wire.sent = [];
    sendAgain('c1', localId);
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent).toMatchObject([{ type: 'chat.input', message: 'A\n\nby Friday' }]);
    expect(wire.sent[0]).not.toHaveProperty('answers');
    expect(echo(localId)).toBeUndefined();
  });

  it('is not sent to a server too old to know which card it answers, by Send again or a reconnect either, and goes once it is updated', async () => {
    seed(...cards('a'));
    usePresenceStore.setState({ serverProtocol: 28 });
    wire.sent = [];
    const localId = (await sendDecisionAnswer('c1', card('a'), { text: 'x', picks: ['A'] }))!;
    await vi.advanceTimersByTimeAsync(0);
    outbox.reconnected();
    sendAgain('c1', localId);
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent).toEqual([]);
    expect(echo(localId)).toMatchObject({ content: 'x', answers: { picks: ['A'] } });
    expect(outbox.get('c1', localId)).toMatchObject({
      failure: { message: 'Patch server needs updating' },
    });
    expect(ids(shownCards('c1'))).toEqual(['a']);

    usePresenceStore.setState({ serverProtocol: 29 });
    sendAgain('c1', localId);
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent).toMatchObject([{ message: 'x', answers: { decisionId: 'a' }, localId }]);
    usePresenceStore.setState({ serverProtocol: null });
  });

  it('stored before the server greeted is held back when it turns out too old', async () => {
    seed(...cards('a'));
    const localId = (await sendDecisionAnswer('c1', card('a'), { text: 'x' }))!;
    await vi.advanceTimersByTimeAsync(0);
    wire.sent = [];
    usePresenceStore.setState({ serverProtocol: 28 });
    outbox.reconnected();
    usePresenceStore.setState({ serverProtocol: null });
    expect(wire.sent).toEqual([]);
    expect(outbox.get('c1', localId)).toHaveProperty('failure');
  });

  it('is gone on Discard, and the card stays up', async () => {
    const localId = await sent();
    useChatStore.getState().applyEvents([refusal(localId, 9)]);
    discardChange('c1', localId);
    expect(echo(localId)).toBeUndefined();
    expect(ids(shownCards('c1'))).toEqual(['a']);
  });
});

describe('the deck at scale', () => {
  it('is not touched, nor made, for a chat with no deck and no cards', () => {
    const before = deck().decks;
    deck().received('c9', [], false);
    expect(deck().decks).toBe(before);
  });

  it('is not touched when the cards shown are as they were', () => {
    deck().received('c1', cards('a', 'b'), false);
    const before = deck().decks;
    deck().received('c1', cards('a', 'b'), true);
    expect(deck().decks).toBe(before);
  });
});

describe('the deck', () => {
  it('is folded until it is opened, and a card arriving does not open it', () => {
    deck().received('c1', cards('a'), false);
    expect(held()).toMatchObject({ open: false, currentId: 'a' });
    deck().openCard('c1', 'a');
    deck().received('c1', cards('a', 'b'), false);
    expect(held()).toMatchObject({ open: true, currentId: 'a' });
  });

  it('puts the card that took the place of the one that left up, and keeps the dock as it was', () => {
    deck().received('c1', cards('a', 'b', 'c'), false);
    deck().openCard('c1', 'b');
    deck().received('c1', cards('a', 'c'), false);
    expect(held()).toMatchObject({ open: true, currentId: 'c' });
    deck().received('c1', cards('a'), false);
    expect(held()).toMatchObject({ open: true, currentId: 'a' });
  });

  it('folds as the card leaves when the composer holds words, so they cannot answer the next', () => {
    deck().received('c1', cards('a', 'b'), false);
    deck().openCard('c1', 'a');
    deck().received('c1', cards('b'), true);
    expect(held()).toMatchObject({ open: false, currentId: 'b' });
  });

  it('does not fold later when the user starts typing, and not for a card that stays', () => {
    deck().received('c1', cards('a', 'b'), false);
    deck().openCard('c1', 'a');
    deck().received('c1', cards('a', 'b'), true);
    expect(held()?.open).toBe(true);
    deck().received('c1', cards('a'), false);
    expect(held()?.open).toBe(true);
  });

  it('closes with the last card, so the next arrives folded', () => {
    deck().received('c1', cards('a'), false);
    deck().openCard('c1', 'a');
    deck().received('c1', [], false);
    expect(held()).toMatchObject({ open: false, currentId: null });
  });

  it('stays folded for a link to a card already settled, and opens from its line', () => {
    deck().received('c1', cards('a'), false);
    deck().openCard('c1', 'gone');
    expect(deckOpen(held(), cards('a'))).toBe(false);
    deck().openCard('c1', 'a');
    expect(deckOpen(held(), cards('a'))).toBe(true);
    deck().openCard('c1', 'gone');
    deck().received('c1', cards('a', 'b'), false);
    expect(held()).toMatchObject({ currentId: 'a', open: false });
  });

  it('opens a linked card that arrives after the link', () => {
    deck().openCard('c1', 'b');
    expect(deckOpen(held(), [])).toBe(false);
    deck().received('c1', cards('a', 'b'), false);
    expect(deckOpen(held(), cards('a', 'b'))).toBe(true);
    expect(held()?.currentId).toBe('b');
  });

  it('goes on to the next card, still open, when a linked card is answered', () => {
    deck().openCard('c1', 'a');
    deck().answered('c1', cards('b'));
    expect(deckOpen(held(), cards('b'))).toBe(true);
  });

  it('steps through the shown cards and stops at the ends', () => {
    const shown = cards('a', 'b', 'c');
    deck().received('c1', shown, false);
    deck().step('c1', shown, 1);
    deck().step('c1', shown, 1);
    deck().step('c1', shown, 1);
    expect(held()?.currentId).toBe('c');
    deck().step('c1', shown, -1);
    expect(held()?.currentId).toBe('b');
    expect(currentCard(held(), shown)?.id).toBe('b');
  });

  it('keeps picks and a draft per card, and drops them with the card', () => {
    deck().received('c1', cards('a', 'b'), false);
    deck().setPicks('c1', 'a', ['A']);
    deck().setDraft('c1', 'b', 'Hi x');
    expect(held()).toMatchObject({ picks: { a: ['A'] }, drafts: { b: 'Hi x' } });
    deck().received('c1', cards('b'), false);
    expect(held()).toMatchObject({ picks: {}, drafts: { b: 'Hi x' } });
  });

  it('is forgotten with the account, and kept apart per chat', () => {
    deck().received('c1', cards('a'), false);
    deck().received('c2', cards('z'), false);
    expect(held('c2')?.currentId).toBe('z');
    useDeckStore.setState(useDeckStore.getInitialState(), true);
    expect(held()).toBeUndefined();
  });

  it('shows the first card when the one it names is no longer shown', () => {
    expect(currentCard({ currentId: 'gone' } as never, cards('a', 'b'))?.id).toBe('a');
    expect(currentCard(undefined, [])).toBeUndefined();
  });
});
