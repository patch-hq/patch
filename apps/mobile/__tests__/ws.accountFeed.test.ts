// The account feed and paged history on the phone (spec/05 § Loading, spec/03 §
// Chat history, § Account feed): against a server that runs the feed, the phone
// resumes it on connect, asks the server alone for history a page at a time,
// and fetches nothing chat by chat.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PatchWs, resetWs } from '../src/api/ws';
import { saveCredential, store } from '../src/lib/credential';
import { useChatStore } from '../src/stores/chatStore';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';

const authOk = { type: 'auth.ok', accountId: 'a', surfaceId: 's', hosts: [], accountFeed: true };
const msg = (chatId: string, seq: number) => ({
  type: 'chat.message',
  chatId,
  seq,
  role: 'assistant',
  content: `m${seq}`,
});
const sent = (type: string): Array<Record<string, unknown>> =>
  FakeWebSocket.last()
    .sent.map((s) => JSON.parse(s as string) as Record<string, unknown>)
    .filter((f) => f['type'] === type);

function connect(): PatchWs {
  const ws = new PatchWs('ws://test/ws');
  ws.connect();
  FakeWebSocket.last().emitOpen();
  return ws;
}

beforeEach(() => {
  installFakeWebSocket();
  vi.useFakeTimers();
  saveCredential('a.b.c');
  store().delete('patch.feedPos');
  store().delete('patch.accountFeed');
  useChatStore.getState()._reset();
});

afterEach(() => {
  resetWs();
  vi.useRealTimers();
  restoreWebSocket();
});

describe('phone with the account feed', () => {
  it('resumes the feed on connect, following the chat on screen, and asks nothing chat by chat', () => {
    useChatStore.setState({ activeChatId: 'c1' });
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    const [resume] = sent('feed.resume');
    expect(resume).toBeDefined();
    expect(resume!['after']).toBeUndefined();
    expect(sent('chat.history_request')).toEqual([]);
    ws.close();
  });

  it('opens a chat on its last screen and pages older entries into record order', () => {
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    ws.requestHistory('c1');
    const [ask] = sent('chat.history_request');
    expect(ask).toMatchObject({ chatId: 'c1', limit: 100 });
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'chat.history',
        requestId: ask!['requestId'],
        chatId: 'c1',
        entries: [msg('c1', 8), msg('c1', 9)],
        more: true,
        through: 9,
        pending: [],
        queued: [],
      }),
    );
    expect(useChatStore.getState().historyMore['c1']).toBe(true);
    ws.loadEarlier('c1');
    const older = sent('chat.history_request')[1];
    expect(older).toMatchObject({ chatId: 'c1', before: 8 });
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'chat.history',
        requestId: older!['requestId'],
        chatId: 'c1',
        entries: [msg('c1', 6), msg('c1', 7)],
        more: false,
        through: 9,
        pending: [],
        queued: [],
      }),
    );
    expect(useChatStore.getState().timelines['c1']?.map((e) => e.seq)).toEqual([6, 7, 8, 9]);
    expect(useChatStore.getState().historyMore['c1']).toBe(false);
    ws.close();
  });

  it('catching up in pages continues from the last entry it was given, not from the live turn ahead of it', () => {
    // The chat is mid-turn while the phone catches up: the streaming reply and
    // the turn's live entries are all ahead of the page just read. Taking the
    // newest thing held as the cursor skipped everything in between.
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    useChatStore.getState().applyEvent(msg('c1', 5) as never);
    ws.requestHistory('c1');
    const [ask] = sent('chat.history_request');
    expect(ask).toMatchObject({ chatId: 'c1', after: 5 });

    const live = (e: unknown): void => FakeWebSocket.last().emitMessage(JSON.stringify(e));
    live({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 900, delta: 'still typing' });
    live(msg('c1', 940));
    live({
      type: 'chat.history',
      requestId: ask!['requestId'],
      chatId: 'c1',
      entries: [msg('c1', 6), msg('c1', 7)],
      more: true,
      through: 940,
      pending: [],
      queued: [],
    });
    vi.advanceTimersByTime(100);

    expect(sent('chat.history_request')[1]).toMatchObject({ chatId: 'c1', after: 7 });
    ws.close();
  });

  it('a page asked for earlier that never comes (socket dropped, or refused) does not leave loading stuck', () => {
    let ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    useChatStore.getState().applyEvent(msg('c1', 8) as never);
    useChatStore.getState().setHistoryMore('c1', true);
    ws.loadEarlier('c1');
    expect(useChatStore.getState().historyLoadingEarlier['c1']).toBe(true);
    FakeWebSocket.last().close();
    expect(useChatStore.getState().historyLoadingEarlier['c1']).toBeUndefined();
    ws.close();

    ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    ws.loadEarlier('c1');
    expect(useChatStore.getState().historyLoadingEarlier['c1']).toBe(true);
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'chat.error',
        chatId: 'c1',
        error: { code: 'chat_not_found', message: 'no such chat' },
        seq: -1,
      }),
    );
    expect(useChatStore.getState().historyLoadingEarlier['c1']).toBeUndefined();
    ws.close();
  });

  it('asks for history from the last finished entry, not from a reply still streaming', () => {
    // The phone comes back to a chat mid-turn: the streaming reply carries the
    // seq it will END on, so counting it skipped everything between the last
    // finished entry and the reply.
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    useChatStore.getState().applyEvent(msg('c1', 5) as never);
    useChatStore.getState().applyEvent({
      type: 'chat.message_delta',
      chatId: 'c1',
      messageSeq: 900,
      delta: 'typing',
    } as never);
    ws.requestHistory('c1');
    expect(sent('chat.history_request')[0]).toMatchObject({ chatId: 'c1', after: 5 });
    ws.close();
  });

  it('tells the server with feed.follow when a chat it did not follow is opened, and not otherwise', () => {
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    const [resume] = sent('feed.resume');
    expect(resume!['follow']).toEqual([]);

    // Opening a chat changes what the phone follows.
    useChatStore.setState({ activeChatId: 'c7' });
    vi.advanceTimersByTime(400);
    const follows = sent('feed.follow');
    expect(follows).toHaveLength(1);
    expect(follows[0]!['follow']).toEqual([{ chatId: 'c7', after: -1 }]);

    // A store change that leaves the set as it was sends nothing.
    useChatStore.setState({ activeChatId: 'c7', timelines: {} });
    vi.advanceTimersByTime(400);
    expect(sent('feed.follow')).toHaveLength(1);

    // Leaving it drops it from the set.
    useChatStore.setState({ activeChatId: null });
    vi.advanceTimersByTime(400);
    expect(sent('feed.follow')[1]!['follow']).toEqual([]);
    ws.close();
  });

  it('follows a chat that comes back into the list (unarchived on another device) without its being opened', () => {
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    expect(sent('feed.resume')[0]!['follow']).toEqual([]);
    // The server tells every device the chat is active again; unarchiving made
    // it the most recently changed chat on the account.
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'chat.state',
        chatId: 'c-back',
        hostId: 'h1',
        name: 'back',
        folder: '/f',
        status: 'active',
        pinned: false,
        permissionMode: 'default',
        lastUpdated: Date.now(),
        chatStatus: { state: 'idle', since: 0 },
      }),
    );
    vi.advanceTimersByTime(400);
    const follows = sent('feed.follow');
    expect(follows).toHaveLength(1);
    expect(follows[0]!['follow']).toEqual([{ chatId: 'c-back', after: -1 }]);
    ws.close();
  });

  it('sends no feed.follow to a server without the feed', () => {
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify({ ...authOk, accountFeed: false }));
    useChatStore.setState({ activeChatId: 'c7' });
    vi.advanceTimersByTime(400);
    expect(sent('feed.follow')).toEqual([]);
    ws.close();
  });

  it('takes a followed chat it held nothing of as its last screen, and asks for it itself when opened later', () => {
    useChatStore.setState({
      activeChatId: 'c1',
      chats: {
        c2: {
          chatId: 'c2',
          name: 'c2',
          hostId: 'h',
          folder: '/f',
          chatStatus: { state: 'idle', since: 0 },
          permissionMode: 'auto',
          status: 'active',
          pinned: false,
          pinnedAt: null,
          lastUpdated: 5,
          pendingWake: null,
          snoozedUntil: null,
        } as never,
      },
    });
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    const [resume] = sent('feed.resume');
    expect(resume!['follow']).toEqual([
      { chatId: 'c1', after: -1 },
      { chatId: 'c2', after: -1 },
    ]);
    // The server answers the open chat with its last screen; older pages remain.
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'chat.history',
        requestId: 'feed.last',
        chatId: 'c1',
        entries: [msg('c1', 98), msg('c1', 99)],
        more: true,
        through: 99,
        pending: [],
        queued: [],
      }),
    );
    expect(useChatStore.getState().timelines['c1']?.map((e) => e.seq)).toEqual([98, 99]);
    expect(useChatStore.getState().historyMore['c1']).toBe(true);
    // Forward catch-up is not asked for: the last screen is already the end.
    expect(sent('chat.history_request')).toEqual([]);
    // The open chat was answered by the feed: asking again is only for what
    // follows its last screen…
    ws.requestHistory('c1');
    expect(sent('chat.history_request')).toEqual([
      expect.objectContaining({ chatId: 'c1', after: 99 }),
    ]);
    // …while a followed chat whose answer went only to the offline copy asks
    // for its own last screen when opened.
    ws.requestHistory('c2');
    expect(sent('chat.history_request')[1]).toEqual(
      expect.objectContaining({ chatId: 'c2', limit: 100 }),
    );
    expect(sent('chat.history_request')[1]!['after']).toBeUndefined();
    ws.close();
  });

  it('keeps the feed position it is sent', () => {
    const ws = connect();
    FakeWebSocket.last().emitMessage(JSON.stringify(authOk));
    FakeWebSocket.last().emitMessage(
      JSON.stringify({
        type: 'feed.reset',
        feedPos: 21,
      }),
    );
    expect(store().getString('patch.feedPos')).toBe('21');
    ws.close();
  });
});
