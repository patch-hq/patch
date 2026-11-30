// Bounded work per chat: however long a chat is, the phone holds a window of it,
// so every commit walks a bounded list (lib/chatWindow). Sizes are the real ones
// that froze the phone: a 10,000-event chat and a roster of 8,500 chats.

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../src/stores/chatStore';
import { CHAT_WINDOW, CHAT_WINDOW_SLACK, cutToWindow } from '../src/lib/chatWindow';
import type { ChatEventEntry } from '../src/stores/chatStore';
import type { ChatListRow } from '../src/stores/types';

const C = 'big';
const msg = (seq: number, role: 'user' | 'assistant' = 'assistant') => ({
  type: 'chat.message' as const,
  chatId: C,
  seq,
  role,
  content: `m${seq}`,
});
const run = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));
const timeline = () => useChatStore.getState().timelines[C] ?? [];

beforeEach(() => {
  useChatStore.getState()._reset();
});

describe('chat window', () => {
  it('a 10,000-event catch-up in one batch leaves a window, newest kept', () => {
    useChatStore.getState().applyEvents(run(1, 10_000));
    const tl = timeline();
    expect(tl.length).toBeLessThanOrEqual(CHAT_WINDOW + CHAT_WINDOW_SLACK);
    expect(tl.length).toBeGreaterThanOrEqual(CHAT_WINDOW);
    expect(tl[tl.length - 1]!.seq).toBe(10_000);
    expect(useChatStore.getState().historyMore[C]).toBe(true);
  });

  it('10,000 live events one at a time never let the timeline pass the window plus slack', () => {
    let longest = 0;
    for (let seq = 1; seq <= 10_000; seq++) {
      useChatStore.getState().applyEvents([msg(seq)]);
      longest = Math.max(longest, timeline().length);
    }
    expect(longest).toBeLessThanOrEqual(CHAT_WINDOW + CHAT_WINDOW_SLACK);
    const seqs = timeline().map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs[seqs.length - 1]).toBe(10_000);
  });

  it('an entry arriving late still takes its place by seq', () => {
    useChatStore.getState().applyEvents([msg(1), msg(2), msg(4)]);
    useChatStore.getState().applyEvents([msg(3)]);
    expect(timeline().map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  it('keeps a question still awaiting its answer, and a message not yet sent', () => {
    const s = useChatStore.getState();
    s.applyEvents([
      {
        type: 'chat.permission_request',
        chatId: C,
        seq: 1,
        requestId: 'r1',
        request: { tool: 'Bash', description: 'run', args: {} },
      } as never,
    ]);
    s.appendLocalUserMessage(C, 'typing', 'local-1');
    s.applyEvents(run(2, 2_000));
    const tl = timeline();
    expect(tl.some((e) => e.kind === 'permission' && e.requestId === 'r1')).toBe(true);
    expect(tl.some((e) => e.localId === 'local-1')).toBe(true);
    expect(tl.length).toBeLessThanOrEqual(CHAT_WINDOW + CHAT_WINDOW_SLACK + 2);
  });

  it('the server saying there is nothing older does not hide what the window cut', () => {
    const s = useChatStore.getState();
    s.applyEvents(run(1, 2_000));
    s.setHistoryMore(C, false);
    expect(useChatStore.getState().historyMore[C]).toBe(true);
  });

  it('an older page the reader asked for is kept: the window grows by its size', () => {
    const s = useChatStore.getState();
    s.applyEvents(run(1_001, 2_000));
    const before = timeline().length;
    s.growWindow(C, 100);
    s.applyEvents(run(901, 1_000));
    expect(timeline().length).toBe(before + 100);
    expect(timeline()[0]!.seq).toBeLessThan(timeline()[1]!.seq);
    // The page reached the start: the server's "no more" now stands.
    s.applyEvents(run(1, 900).slice(-5));
    s.setHistoryMore(C, false);
    expect(useChatStore.getState().historyMore[C]).toBe(false);
  });

  it('cutToWindow leaves a list within window plus slack alone', () => {
    const list = run(1, CHAT_WINDOW + CHAT_WINDOW_SLACK).map(
      (e) => ({ seq: e.seq, kind: 'message' }) as ChatEventEntry,
    );
    expect(cutToWindow(list, CHAT_WINDOW)).toBeNull();
  });
});

describe('roster at the size of the real account', () => {
  const rows = (n: number): ChatListRow[] =>
    Array.from({ length: n }, (_, i) => ({
      chatId: `chat${i}`,
      name: `chat ${i}`,
      folder: `/f${i % 40}`,
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1_000 + i,
      chatStatus: { state: 'idle', since: 0 },
    })) as ChatListRow[];

  it('an event for one chat among 8,554 leaves every other row untouched', () => {
    const s = useChatStore.getState();
    s.hydrate(rows(8_554));
    const before = useChatStore.getState().chats;
    s.applyEvents([{ ...msg(1), chatId: 'chat7' }]);
    const after = useChatStore.getState().chats;
    let changed = 0;
    for (const id of Object.keys(after)) if (after[id] !== before[id]) changed++;
    expect(changed).toBe(1);
  });
});
