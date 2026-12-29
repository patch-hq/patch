// app/chats/[chatId].tsx — opening a chat at a search hit (spec/03 § Chat
// search): the route's `seq` param names the matched message, and the
// transcript lands on the row holding it — mid-screen, following off, the
// scroll-to-bottom button up, the row tinted for a moment. Observed through
// the FlatList stub's call log (__flatListCalls), as chatDetail.scroll does;
// every test uses its own chatId because the screen's scroll memory is a
// module-level map that outlives a test.
//
// The list is INVERTED: data is newest-first, so the row index a jump asks for
// counts back from the newest message.

import { useActiveChatStore } from '../src/stores/activeChatStore';
import React from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actSync,
  actAsync,
  update,
} from './testUtils/render';
import { useChatStore, usePresenceStore } from '@patch/client';
import { __flatListCalls, __resetFlatListCalls } from './stubs/react-native';
import { __setLocalSearchParams } from './stubs/expo-router';
import { JUMP_HIGHLIGHT_MS, JUMP_WAIT_MS } from '../src/lib/chatJump';

vi.mock('../src/api/rest', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    deleteChat: vi.fn(),
    pinChat: vi.fn(),
  },
}));
vi.mock('../src/api/ws', () => ({
  getWs: () => ({
    send: vi.fn(),
    safeSend: vi.fn(),
    requestHistory: vi.fn(),
  }),
}));
vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn() }));

let ChatDetailScreen: React.ComponentType;

const mounted: ReactTestRenderer[] = [];
function render(element: React.ReactElement): ReactTestRenderer {
  const r = renderRN(element);
  mounted.push(r);
  return r;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.clearAllMocks();
  __resetFlatListCalls();
  useChatStore.getState()._reset();
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hostOnline: true, hostsSeeded: true });
  const mod = await import('../app/chats/[chatId]');
  ChatDetailScreen = mod.default;
});

afterEach(() => {
  actSync(() => {
    for (const r of mounted.splice(0)) r.unmount();
  });
  vi.useRealTimers();
});

/** Let the FlatList stub's microtask-fired `onContentSizeChange` land. */
async function flushMicro(): Promise<void> {
  await actAsync(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function seedChat(chatId: string): void {
  useChatStore.getState().show(chatId);
  useChatStore.getState().hydrate([
    {
      chatId,
      name: 'Chat',
      folder: '~/a',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 1,
    },
  ]);
}

function message(chatId: string, seq: number): void {
  useChatStore.getState().applyEvent({
    type: 'chat.message',
    chatId,
    seq,
    role: 'assistant',
    content: `msg ${seq}`,
  });
}

function jumps(): Array<{ index: number; viewPosition?: number; animated?: boolean }> {
  return __flatListCalls
    .filter((c) => c.method === 'scrollToIndex')
    .map((c) => c.args[0] as { index: number; viewPosition?: number; animated?: boolean });
}

function scrolledToNewest(): boolean {
  return __flatListCalls.some(
    (c) => c.method === 'scrollToOffset' && (c.args[0] as { offset: number }).offset === 0,
  );
}

describe('jump to a search hit', () => {
  it('scrolls the row holding the seq to mid-screen, stops following, and tints it', async () => {
    seedChat('jump-1');
    for (let s = 1; s <= 5; s++) message('jump-1', s);
    __setLocalSearchParams({ chatId: 'jump-1', seq: '2' });
    useActiveChatStore.getState().setActiveChat('jump-1');
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    // Newest-first: seq 5 is index 0, so seq 2 is index 3.
    expect(jumps()).toEqual([{ index: 3, viewPosition: 0.5, animated: false }]);
    // The open's usual pin to the newest message did not run over it.
    expect(scrolledToNewest()).toBe(false);
    expect(findHost(r.root, byTestId('scroll-to-bottom'))).toBeTruthy();
    expect(textOf(findHost(r.root, byTestId('jump-highlight')))).toContain('msg 2');

    await actAsync(async () => {
      vi.advanceTimersByTime(JUMP_HIGHLIGHT_MS);
    });
    expect(queryHost(r.root, byTestId('jump-highlight'))).toBeNull();
  });

  it('finds a seq folded into a tool run', async () => {
    seedChat('jump-group');
    message('jump-group', 1);
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'jump-group',
      seq: 2,
      callId: 't1',
      tool: 'Read',
      args: { file_path: '/a' },
    });
    useChatStore.getState().applyEvent({
      type: 'chat.tool_result',
      chatId: 'jump-group',
      seq: 3,
      callId: 't1',
      result: { ok: true },
    });
    message('jump-group', 4);
    __setLocalSearchParams({ chatId: 'jump-group', seq: '3' });
    useActiveChatStore.getState().setActiveChat('jump-group');
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    // Rows newest-first: [msg 4, tool run (2,3), msg 1].
    expect(useChatStore.getState().timelines['jump-group']).toHaveLength(4);
    expect(jumps().map((j) => j.index)).toEqual([1]);
    expect(textOf(findHost(r.root, byTestId('jump-highlight')))).not.toContain('msg');
  });

  it('waits for a seq the transcript has not hydrated yet, then jumps once', async () => {
    seedChat('jump-late');
    message('jump-late', 1);
    message('jump-late', 2);
    __setLocalSearchParams({ chatId: 'jump-late', seq: '4' });
    useActiveChatStore.getState().setActiveChat('jump-late');
    render(<ChatDetailScreen />);
    await flushMicro();
    // Not there yet: the chat opens normally meanwhile.
    expect(jumps()).toEqual([]);
    expect(scrolledToNewest()).toBe(true);

    actSync(() => {
      message('jump-late', 3);
      message('jump-late', 4);
      message('jump-late', 5);
    });
    await flushMicro();
    expect(jumps()).toEqual([{ index: 1, viewPosition: 0.5, animated: false }]);

    // Later growth never re-jumps, and — following off — never re-pins either.
    __resetFlatListCalls();
    actSync(() => message('jump-late', 6));
    await flushMicro();
    expect(__flatListCalls).toEqual([]);
  });

  it('gives up after the wait and leaves the chat where it opened', async () => {
    seedChat('jump-never');
    message('jump-never', 1);
    __setLocalSearchParams({ chatId: 'jump-never', seq: '9' });
    useActiveChatStore.getState().setActiveChat('jump-never');
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    await actAsync(async () => {
      vi.advanceTimersByTime(JUMP_WAIT_MS + 1);
    });
    actSync(() => {
      for (let s = 2; s <= 9; s++) message('jump-never', s);
    });
    await flushMicro();
    expect(jumps()).toEqual([]);
    expect(queryHost(r.root, byTestId('jump-highlight'))).toBeNull();
  });

  it('a seq arriving on an already-open chat jumps straight away', async () => {
    seedChat('jump-param');
    for (let s = 1; s <= 3; s++) message('jump-param', s);
    __setLocalSearchParams({ chatId: 'jump-param' });
    useActiveChatStore.getState().setActiveChat('jump-param');
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    expect(jumps()).toEqual([]);
    __setLocalSearchParams({ chatId: 'jump-param', seq: '1' });
    useActiveChatStore.getState().setActiveChat('jump-param');
    update(r, <ChatDetailScreen />);
    expect(jumps()).toEqual([{ index: 2, viewPosition: 0.5, animated: false }]);
  });

  it('opens at the oldest waiting card when a later one was answered, and the scroll button goes back to it', async () => {
    const chatId = 'jump-waiting';
    seedChat(chatId);
    message(chatId, 1);
    for (const seq of [2, 3]) {
      useChatStore.getState().applyEvent({
        type: 'chat.permission_request',
        chatId,
        seq,
        requestId: `r${seq}`,
        request: { tool: 'Bash', args: { command: `ls ${seq}` } },
      } as never);
    }
    useChatStore.getState().resolvePermission(chatId, 'r3', 'approve');
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        [chatId]: {
          ...s.chats[chatId]!,
          chatStatus: { state: 'waiting_for_user', since: 0, waitingOn: 'permission' },
        },
      },
    }));
    __setLocalSearchParams({ chatId });
    useActiveChatStore.getState().setActiveChat(chatId);
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    // Newest-first: the answered card is index 0, the waiting one index 1.
    expect(jumps().map((j) => j.index)).toEqual([1]);

    __resetFlatListCalls();
    const show = (index: number): void =>
      actSync(() =>
        r.root
          .find((n) => typeof n.props['onViewableItemsChanged'] === 'function')
          .props['onViewableItemsChanged']({ viewableItems: [{ index }] }),
      );
    const button = () => findHost(r.root, byTestId('scroll-to-bottom'));
    show(1);
    expect(button().props['accessibilityLabel']).toBe('Scroll to latest message');
    show(0);
    expect(button().props['accessibilityLabel']).toBe('Needs your approval. Go to what is waiting');
    actSync(() => button().props['onPress']());
    expect(jumps().map((j) => j.index)).toEqual([1]);
    expect(scrolledToNewest()).toBe(false);
  });

  it('ignores a seq param that is not a number', async () => {
    seedChat('jump-bad');
    message('jump-bad', 1);
    __setLocalSearchParams({ chatId: 'jump-bad', seq: 'abc' });
    useActiveChatStore.getState().setActiveChat('jump-bad');
    render(<ChatDetailScreen />);
    await flushMicro();
    expect(jumps()).toEqual([]);
    expect(scrolledToNewest()).toBe(true);
  });

  it('a later open without the param lands at the newest message as before', async () => {
    seedChat('jump-reopen');
    for (let s = 1; s <= 3; s++) message('jump-reopen', s);
    __setLocalSearchParams({ chatId: 'jump-reopen', seq: '1' });
    useActiveChatStore.getState().setActiveChat('jump-reopen');
    const first = render(<ChatDetailScreen />);
    await flushMicro();
    expect(jumps()).toHaveLength(1);
    actSync(() => first.unmount());
    mounted.splice(mounted.indexOf(first), 1);

    __resetFlatListCalls();
    __setLocalSearchParams({ chatId: 'jump-reopen' });
    useActiveChatStore.getState().setActiveChat('jump-reopen');
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    expect(jumps()).toEqual([]);
    expect(scrolledToNewest()).toBe(true);
    expect(queryHost(r.root, byTestId('scroll-to-bottom'))).toBeNull();
  });
});

describe('a jump to a row the list has not laid out', () => {
  // The list only guesses where a row it has not laid out is, so a jump is made once more when the row has been.
  async function jumpedTo(chatId: string) {
    seedChat(chatId);
    for (let s = 1; s <= 5; s++) message(chatId, s);
    __setLocalSearchParams({ chatId, seq: '2' });
    const r = render(<ChatDetailScreen />);
    await flushMicro();
    const list = findHost(r.root, (i) => i.type === 'FlatList');
    return { list, row: { key: 'm2' } };
  }
  function layOut(list: ReturnType<typeof findHost>, row: { key: string }, height: number): void {
    const cell = render(
      React.createElement(list.props.CellRendererComponent, { item: row, style: {} }, null),
    );
    actSync(() =>
      findHost(cell.root, (i) => i.type === 'View').props.onLayout({
        nativeEvent: { layout: { height } },
      }),
    );
  }

  it('asks again once that row has been laid out, and then stops asking', async () => {
    const { list, row } = await jumpedTo('jump-unseen');
    expect(jumps()).toHaveLength(1);
    layOut(list, row, 300);
    expect(jumps()).toHaveLength(2);
    expect(jumps()[1]).toEqual(jumps()[0]);
    layOut(list, row, 340);
    expect(jumps()).toHaveLength(2);
  });

  it('does not ask again for a row the list had already laid out', async () => {
    seedChat('jump-seen');
    for (let s = 1; s <= 5; s++) message('jump-seen', s);
    __setLocalSearchParams({ chatId: 'jump-seen', seq: '2' });
    useActiveChatStore.getState().setActiveChat('jump-seen');
    const r = render(<ChatDetailScreen />);
    const list = findHost(r.root, (i) => i.type === 'FlatList');
    const row = { key: 'm2' };
    layOut(list, row, 300);
    await flushMicro();
    expect(jumps()).toHaveLength(1);
    layOut(list, row, 340);
    expect(jumps()).toHaveLength(1);
  });

  it('is dropped when the reader takes hold of the list', async () => {
    const { list, row } = await jumpedTo('jump-grabbed');
    actSync(() => list.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 800 } } }));
    layOut(list, row, 300);
    expect(jumps()).toHaveLength(1);
  });

  it('is not repeated by content arriving behind it', async () => {
    await jumpedTo('jump-content');
    actSync(() => message('jump-content', 6));
    await flushMicro();
    expect(jumps()).toHaveLength(1);
  });
});
