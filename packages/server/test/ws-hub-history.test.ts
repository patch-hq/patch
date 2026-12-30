// How the hub answers a surface's history request from the server's record
// (spec/03 § Chat history, spec/04 § Branching), driven directly: the whole
// history of a chat whose host is offline, any branch's track (a side thread's
// included) laid out from the record, each open request on the track it was
// raised on, and the branch graph alongside. The host is never asked.

import { describe, it, expect, vi } from 'vitest';
import { decode, type WireEvent } from '@patch/wire';
import { emptyFacts } from '../src/chat-status.js';
import type { ChatSummary } from '@patch/wire';
import { ChatHistory } from '../src/ws/history.js';
import { openStore } from './records/fixture.js';

const say = (seq: number, branchId?: string): WireEvent =>
  ({
    type: 'chat.message',
    chatId: 'c1',
    role: 'assistant',
    content: `m${seq}`,
    seq,
    ...(branchId !== undefined ? { branchId } : {}),
  }) as WireEvent;

const branches = [
  { branchId: 'main', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 1 },
  {
    branchId: 'side',
    parentBranchId: 'main',
    forkFromSeq: 1,
    label: 'side 1',
    createdAt: 2,
    sideThread: true as const,
  },
];

async function setup() {
  const { store } = await openStore();
  const row = {
    chatId: 'c1',
    hostId: 'd1',
    folder: '/w',
    branches,
    activeBranchId: 'main',
  } as unknown as ChatSummary;
  const history = new ChatHistory({
    logger: { error: (...a: unknown[]) => void console.error(...a) },
    chatState: { open: async () => row, held: () => row, factsOf: emptyFacts },
    records: store,
  });
  const sent: WireEvent[] = [];
  const conn = {
    watchedChats: new Set<string>(),
    socket: { OPEN: 1, readyState: 1, send: (data: string) => sent.push(decode(data)) },
  };
  const ask = async (
    a: { branchId?: string; after?: number; before?: number; limit?: number } = {},
  ) => {
    const before = sent.length;
    history.watch(conn as never, { requestId: 'r1', chatId: 'c1', ...a });
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(before));
    await vi.waitFor(() => expect(sent.some((e) => e.type === 'chat.running')).toBe(true));
  };
  const last = (): Extract<WireEvent, { type: 'chat.history' }> =>
    [...sent].reverse().find((e) => e.type === 'chat.history') as Extract<
      WireEvent,
      { type: 'chat.history' }
    >;
  const take = (...events: WireEvent[]) => store.append(events);
  return { history, store, sent, ask, last, take };
}

const seqs = (events: unknown[]): number[] => events.map((e) => (e as { seq: number }).seq);

describe("answering history from the server's record", () => {
  it("answers with the chat's whole history from the record", async () => {
    const { take, ask, last } = await setup();
    await take(...[0, 1, 2].map((seq) => say(seq, 'main')));
    await ask();
    expect(seqs(last().entries)).toEqual([0, 1, 2]);
    expect(last().more).toBe(false);
    expect(last().through).toBe(2);
  });

  it("keeps a side thread's entries off the main track, and serves its own track when asked", async () => {
    const { take, ask, last, sent } = await setup();
    await take(...[0, 1, 2].map((seq) => say(seq, 'main')), say(3, 'side'), say(4, 'main'));
    await ask();
    expect(seqs(last().entries)).toEqual([0, 1, 2, 4]);
    sent.length = 0;
    await ask({ branchId: 'side' });
    expect(last().branchId).toBe('side');
    expect(seqs(last().entries)).toEqual([0, 1, 3]);
    // Entries never carry their branch out to a surface.
    expect(last().entries[2]).not.toHaveProperty('branchId');
  });

  it('follows the history with what is running: the latest list, and an empty one when nothing is', async () => {
    const { ask, sent, history } = await setup();
    await ask();
    expect(sent.find((e) => e.type === 'chat.running')).toMatchObject({ chatId: 'c1', items: [] });

    const item = {
      kind: 'agent',
      id: 'a1',
      label: 'a',
      status: 'running',
      startedAt: 1,
      canStop: true,
    };
    history.noteRunning({ type: 'chat.running', chatId: 'c1', items: [item] } as never);
    sent.length = 0;
    await ask();
    expect(sent.find((e) => e.type === 'chat.running')).toMatchObject({ items: [item] });

    history.noteRunning({ type: 'chat.running', chatId: 'c1', items: [] } as never);
    sent.length = 0;
    await ask();
    expect(sent.find((e) => e.type === 'chat.running')).toMatchObject({ items: [] });
  });

  it('sends a page that starts watching mid-reply the whole reply so far, and nothing once it is recorded', async () => {
    const { ask, sent, history } = await setup();
    const delta = (delta: string, offset: number) =>
      ({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 4, delta, offset }) as never;
    history.noteDelta(delta('On Wickes ', 0));
    history.noteDelta(delta('and B&Q', 10));
    await ask();
    expect(sent.filter((e) => e.type === 'chat.message_delta')).toEqual([
      {
        type: 'chat.message_delta',
        chatId: 'c1',
        messageSeq: 4,
        delta: 'On Wickes and B&Q',
        offset: 0,
      },
    ]);

    history.noteRecorded('c1', 4);
    sent.length = 0;
    await ask();
    expect(sent.some((e) => e.type === 'chat.message_delta')).toBe(false);
  });

  it('sends the branch graph before the history, so pending requests fold against it', async () => {
    const { take, ask, sent } = await setup();
    await take(say(0, 'main'));
    await ask();
    const at = (type: string) => sent.findIndex((e) => e.type === type);
    expect(sent[at('chat.branches')]).toMatchObject({ chatId: 'c1', activeBranchId: 'main' });
    expect(at('chat.branches')).toBeLessThan(at('chat.history'));
  });

  it('sends each open question with the track it was raised on', async () => {
    const { take, ask, last, sent } = await setup();
    await take(say(0, 'main'));
    const question = (requestId: string, branchId?: string): WireEvent =>
      ({
        type: 'chat.permission_request',
        chatId: 'c1',
        requestId,
        request: { tool: 'AskUserQuestion', args: { questions: [] } },
        seq: 1,
        ...(branchId !== undefined ? { branchId } : {}),
      }) as WireEvent;
    await take(question('main-q', 'main'), question('side-q', 'side'));
    await ask();
    expect(last().pending.map((p) => (p as { requestId: string }).requestId)).toEqual(['main-q']);
    expect(last().pending[0]).not.toHaveProperty('branchId');
    sent.length = 0;
    await ask({ branchId: 'side' });
    expect(last().pending.map((p) => (p as { requestId: string }).requestId)).toEqual(['side-q']);
    expect(last().pending[0]).toMatchObject({ branchId: 'side' });
  });
});
