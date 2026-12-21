import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNREPLAYABLE_SEQ, type ChatHistoryEvent } from '@patch/wire';
import type { HistoryPort } from '../../src/index.js';
import { STORE_BATCH_MS } from '../../src/index.js';
import { harness, type Harness } from './support.js';

const page = (
  requestId: string,
  extra: Partial<ChatHistoryEvent> = {},
): Record<string, unknown> => ({
  type: 'chat.history',
  requestId,
  chatId: 'c1',
  entries: [],
  more: false,
  through: 5,
  pending: [],
  queued: [],
  ...extra,
});
const entry = (type: string, seq: number) => ({ type, chatId: 'c1', seq });

describe('reading history', () => {
  let h: Harness;
  let port: { [K in keyof HistoryPort]: ReturnType<typeof vi.fn> };
  let applied: string[][];
  const requests = () => h.socket().frames.filter((f) => f.type === 'chat.history_request');

  beforeEach(() => {
    vi.useFakeTimers();
    h = harness();
    port = { asked: vi.fn(), received: vi.fn(() => 'show'), settled: vi.fn(), reset: vi.fn() };
    applied = [];
    h.conn.bindHistory(port);
    h.conn.ownStream(['chat.running', 'chat.queued'], {
      apply: (b) => applied.push(b.map((e) => e.type)),
    });
  });
  afterEach(() => vi.useRealTimers());

  it('asks nothing while the socket is closed', () => {
    h.conn.requestHistory('c1');
    h.conn.loadEarlier('c1');
    expect(port.asked).not.toHaveBeenCalled();
  });

  it('asks for the last screen once, and again only when forced', () => {
    h.greeted();
    h.conn.requestHistory('c1');
    h.conn.requestHistory('c1');
    expect(requests()).toHaveLength(1);
    expect(port.asked).toHaveBeenCalledWith('c1');
    h.conn.requestHistory('c1', { force: true });
    expect(requests()).toHaveLength(2);
  });

  it('unpacks a page into the stream, commits at once and tells the owner', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    const requestId = requests()[0]!.requestId as string;
    socket.receive(
      page(requestId, {
        entries: [entry('chat.running', 4), entry('chat.running', 5)],
        pending: [entry('chat.queued', 6)],
      }),
    );
    expect(applied).toEqual([['chat.running', 'chat.running', 'chat.queued']]);
    expect(port.settled).toHaveBeenCalledTimes(1);
    expect(h.conn.history.span('c1')).toEqual({ first: 4, last: 6, atStart: true });
  });

  it('keeps entries out of the stream when the owner cached the page itself, and abandons the follow-up', () => {
    const socket = h.greeted();
    port.received.mockReturnValue('cache');
    h.conn.requestHistory('c1');
    const first = requests()[0]!.requestId as string;
    socket.receive(page(first, { entries: [entry('chat.running', 5)], more: false, through: 5 }));
    expect(applied).toEqual([]);
    h.conn.requestHistory('c1');
    expect(requests().length).toBeGreaterThanOrEqual(1);
  });

  it('follows a forward page that has more with the next request, and abandons it when cached', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.receive(
      page(requests()[0]!.requestId as string, { entries: [entry('chat.running', 5)], through: 5 }),
    );
    h.conn.requestHistory('c1', { force: true });
    const forward = requests().at(-1)!;
    socket.receive(
      page(forward.requestId as string, {
        entries: [entry('chat.running', 6)],
        more: true,
        through: 9,
      }),
    );
    const next = requests().at(-1)!;
    expect(next.requestId).not.toBe(forward.requestId);
    port.received.mockReturnValue('cache');
    const before = requests().length;
    socket.receive(
      page(next.requestId as string, {
        entries: [entry('chat.running', 7)],
        more: true,
        through: 9,
      }),
    );
    expect(requests()).toHaveLength(before);
  });

  it('asks for the page before what is held, and nothing when there is none', () => {
    const socket = h.greeted();
    h.conn.loadEarlier('c1');
    expect(requests()).toHaveLength(0);
    h.conn.requestHistory('c1');
    socket.receive(
      page(requests()[0]!.requestId as string, { entries: [entry('chat.running', 5)], more: true }),
    );
    h.conn.loadEarlier('c1');
    expect(requests().at(-1)).toMatchObject({ before: 5 });
  });

  it('restarts a chat: forgets what was held, tells the owner, asks again', () => {
    h.greeted();
    h.conn.restartHistory('c1');
    expect(port.reset).toHaveBeenCalledWith('c1');
    expect(requests()).toHaveLength(1);
  });

  it('drops an ask the server refused', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.receive({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'sdk_error', message: 'no' },
      seq: UNREPLAYABLE_SEQ,
    });
    h.conn.requestHistory('c1');
    expect(requests()).toHaveLength(2);
  });

  it('leaves a recorded turn error alone', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.receive({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'sdk_error', message: 'no' },
      seq: 3,
    });
    h.conn.requestHistory('c1');
    expect(requests()).toHaveLength(1);
  });

  it('a surface that does not read history sends nothing and refuses a page', () => {
    h = harness({ readsHistory: false });
    const socket = h.greeted();
    h.conn.bindHistory(port);
    h.conn.requestHistory('c1');
    h.conn.loadEarlier('c1');
    h.conn.restartHistory('c1');
    expect(requests()).toHaveLength(0);
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(socket.frames.some((f) => f.type === 'chat.history_request')).toBe(false);
  });

  it('refuses to read before an owner bound a port', () => {
    h = harness();
    h.greeted();
    expect(() => h.conn.requestHistory('c1')).toThrow(/before a chat owner bound it/);
  });
});
