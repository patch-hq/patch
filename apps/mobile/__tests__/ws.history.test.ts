// What the phone holds of each chat's history, and what it asks the server for
// (spec/03 § Chat history): scenarios through the real socket handler, the
// ledger and the transcript cache.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Connection } from '@patch/client';
import { resetWs } from '../src/api/ws';
import { createMobileConnection } from '../src/connection';
import { restoreFromCache } from '../src/connection/chatEvents';
import { saveCredential, store } from '../src/lib/credential';
import { useChatStore } from '../src/stores/chatStore';
import { CHAT_WINDOW, resetChatWindows } from '../src/lib/chatWindow';
import { __resetPendingForTests, heldSpan, loadTranscript } from '../src/lib/transcriptCache';
import { __clearAllMmkv } from './stubs/mmkv';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';

const authOk = {
  type: 'auth.ok',
  protocol: WIRE_PROTOCOL_VERSION,
  accountId: 'a',
  surfaceId: 's',
  hosts: [],
  accountFeed: true,
};
const msg = (chatId: string, seq: number) => ({
  type: 'chat.message',
  chatId,
  seq,
  role: 'assistant',
  content: `m${seq}`,
});
const range = (chatId: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => msg(chatId, from + i));
const asks = (): Array<Record<string, unknown>> =>
  FakeWebSocket.last()
    .sent.map((s) => JSON.parse(s as string) as Record<string, unknown>)
    .filter((f) => f['type'] === 'chat.history_request');
const emit = (e: unknown): void => FakeWebSocket.last().emitMessage(JSON.stringify(e));
const page = (
  requestId: unknown,
  chatId: string,
  entries: unknown[],
  more: boolean,
  through: number,
) => ({ type: 'chat.history', requestId, chatId, entries, more, through, pending: [], queued: [] });

let ws: Connection;

beforeEach(() => {
  installFakeWebSocket();
  vi.useFakeTimers();
  __clearAllMmkv();
  saveCredential('a.b.c');
  store().remove('patch.feedPos');
  __resetPendingForTests();
  resetChatWindows();
  useChatStore.getState()._reset();
  ws = createMobileConnection();
  ws.connect();
  FakeWebSocket.last().emitOpen();
  emit(authOk);
});

afterEach(() => {
  resetWs();
  vi.useRealTimers();
  restoreWebSocket();
});

describe('history held per chat', () => {
  it('live entries of a chat never read do not stand for its history: opening asks for the last screen', () => {
    emit(msg('c1', 40));
    emit(msg('c1', 41));
    vi.advanceTimersByTime(100);
    ws.requestHistory('c1');
    expect(asks()[0]).toMatchObject({ chatId: 'c1', limit: 100 });
    expect(asks()[0]!['after']).toBeUndefined();
    emit(page(asks()[0]!['requestId'], 'c1', range('c1', 30, 41), true, 41));
    expect(ws.history.hasOlder('c1')).toBe(true);
    ws.loadEarlier('c1');
    expect(asks()[1]).toMatchObject({ chatId: 'c1', before: 30 });
  });

  it('an error row seen before the chat is read does not move what is asked for', () => {
    emit({
      type: 'chat.error',
      chatId: 'c1',
      seq: 200,
      error: { code: 'chat_not_found', message: 'boom' },
    });
    vi.advanceTimersByTime(100);
    expect(useChatStore.getState().timelines['c1']).toHaveLength(1);
    ws.requestHistory('c1');
    expect(asks()[0]!['after']).toBeUndefined();
  });

  it('a gap in the middle is asked for from the end of what is contiguous', () => {
    ws.history.restore('c1', { first: 1, last: 50, atStart: true });
    emit(msg('c1', 80));
    vi.advanceTimersByTime(100);
    ws.requestHistory('c1');
    expect(asks()[0]).toMatchObject({ chatId: 'c1', after: 50 });
  });

  it('once a read has reached the latest, live entries extend what is held', () => {
    ws.requestHistory('c1');
    emit(page(asks()[0]!['requestId'], 'c1', range('c1', 1, 5), false, 5));
    emit(msg('c1', 6));
    vi.advanceTimersByTime(100);
    expect(ws.history.cursor('c1')).toBe(6);
    expect(heldSpan('c1')).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(heldSpan('c1')).toEqual({ first: 1, last: 6, atStart: true });
  });

  it('catching up in pages continues from the last entry given, not from the live turn ahead of it', () => {
    ws.history.restore('c1', { first: 1, last: 5, atStart: true });
    ws.requestHistory('c1');
    emit(msg('c1', 940));
    emit(page(asks()[0]!['requestId'], 'c1', [msg('c1', 6), msg('c1', 7)], true, 940));
    expect(asks()[1]).toMatchObject({ chatId: 'c1', after: 7 });
  });

  it('a socket that closes forgets what it asked: the chat asks again on the next one', () => {
    ws.requestHistory('c1');
    FakeWebSocket.last().close();
    ws.history.socketClosed();
    ws.requestHistory('c1');
    FakeWebSocket.last().emitOpen();
    emit(authOk);
    ws.requestHistory('c1');
    expect(asks().length).toBeGreaterThan(0);
  });

  it('reloads from a partial cache: paints what is held and asks only for what follows it', () => {
    ws.requestHistory('c1');
    emit(page(asks()[0]!['requestId'], 'c1', range('c1', 10, 20), true, 20));
    vi.advanceTimersByTime(1000);
    ws.close();
    resetWs();

    installFakeWebSocket();
    useChatStore.getState()._reset();
    const again = createMobileConnection();
    again.connect();
    FakeWebSocket.last().emitOpen();
    emit(authOk);
    const held = loadTranscript('c1')!;
    restoreFromCache(again, 'c1', held);
    again.requestHistory('c1', { force: true });
    expect(useChatStore.getState().timelines['c1']!.length).toBe(11);
    expect(again.history.hasOlder('c1')).toBe(true);
    expect(asks().at(-1)).toMatchObject({ chatId: 'c1', after: 20 });
  });

  it('a window cut moves the start of what is held, so the next earlier page asks from there', () => {
    ws.requestHistory('c1');
    const total = CHAT_WINDOW + 300;
    emit(page(asks()[0]!['requestId'], 'c1', range('c1', 1, total), false, total));
    const first = useChatStore.getState().timelines['c1']![0]!.seq;
    expect(first).toBeGreaterThan(1);
    expect(ws.history.span('c1')).toMatchObject({ first, atStart: false });
    expect(ws.history.hasOlder('c1')).toBe(true);
    ws.loadEarlier('c1');
    expect(asks()[1]).toMatchObject({ before: first });
  });

  it('restarting a chat forgets what is held and reads its last screen again', () => {
    ws.requestHistory('c1');
    emit(page(asks()[0]!['requestId'], 'c1', range('c1', 1, 5), false, 5));
    ws.restartHistory('c1');
    expect(useChatStore.getState().timelines['c1']).toEqual([]);
    expect(asks()[1]!['after']).toBeUndefined();
    expect(asks()[1]).toMatchObject({ chatId: 'c1', limit: 100 });
  });

  it('a list shorter than the screen keeps loading older pages until the start is reached', () => {
    ws.requestHistory('c1');
    emit(page(asks()[0]!['requestId'], 'c1', range('c1', 8, 9), true, 9));
    for (const [from, to, more] of [
      [6, 7, true],
      [4, 5, true],
      [1, 3, false],
    ] as const) {
      ws.loadEarlier('c1');
      emit(page(asks().at(-1)!['requestId'], 'c1', range('c1', from, to), more, 9));
    }
    expect(useChatStore.getState().timelines['c1']!.map((e) => e.seq)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    expect(ws.history.hasOlder('c1')).toBe(false);
    ws.loadEarlier('c1');
    expect(asks()).toHaveLength(4);
  });
});
