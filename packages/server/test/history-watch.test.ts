// A surface that starts watching a chat is sent its page, then what happened since, once each; and one that
// cannot keep up is dropped rather than buffered without bound (spec/03 § Chat history).

import { describe, expect, it, vi } from 'vitest';
import { decode, rootBranch, rootBranchId, type WireEvent } from '@patch/wire';
import { emptyFacts } from '../src/chat-status.js';
import type { ConnectedSurface } from '../src/areas/connections.js';
import type { ChatSummary } from '@patch/wire';
import { CATCH_UP_BUFFER, ChatHistory, HISTORY_PAGE_BYTES } from '../src/ws/history.js';
import { fanOut, SLOW_SURFACE_BYTES } from '../src/ws/host-frames/fan-out.js';
import { message, openStore } from './records/fixture.js';

const row = {
  chatId: 'c',
  branches: [rootBranch('c', 0)],
  activeBranchId: rootBranchId('c'),
} as unknown as ChatSummary;

function surface(over: Record<string, unknown> = {}) {
  const sent: WireEvent[] = [];
  const closed: number[] = [];
  const conn = {
    surfaceId: 's1',
    watchedChats: new Set<string>(),
    socket: {
      OPEN: 1,
      readyState: 1,
      bufferedAmount: 0,
      send: (wire: string) => sent.push(decode(wire) as WireEvent),
      close: (code: number) => closed.push(code),
      ...over,
    },
  } as unknown as ConnectedSurface;
  return { conn, sent, closed };
}

async function world() {
  const { store: records } = await openStore();
  await records.append([message('c', 0), message('c', 1), message('c', 2)]);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slow = {
    page: async (...args: Parameters<typeof records.page>) => {
      const page = await records.page(...args);
      await gate;
      return page;
    },
    openRequests: records.openRequests.bind(records),
  };
  const history = new ChatHistory({
    logger: { error: () => undefined },
    chatState: { open: async () => row, held: () => row, factsOf: emptyFacts },
    records: slow,
  });
  return { history, release };
}

const live = (seq: number) => message('c', seq) as WireEvent;
const seqs = (events: WireEvent[]) =>
  events.filter((e) => e.type === 'chat.message').map((e) => (e as { seq: number }).seq);

describe('watching a chat', () => {
  it('sends the page, then the live entries it does not hold, each once', async () => {
    const { history, release } = await world();
    const { conn, sent } = surface();
    history.watch(conn, { requestId: 'r', chatId: 'c' });
    expect(conn.watchedChats.has('c')).toBe(true);
    // Recorded after the page was read, and one the page already holds: both arrive while it is on its way.
    expect(history.divert(conn, 'c', live(2))).toBe(true);
    expect(history.divert(conn, 'c', live(3))).toBe(true);
    expect(sent).toEqual([]);
    release();
    await vi.waitFor(() => expect(seqs(sent)).toEqual([3]));
    const history_ = sent.find((e) => e.type === 'chat.history') as { entries: unknown[] };
    expect(history_.entries).toHaveLength(3);
    expect(sent.map((e) => e.type).slice(0, 2)).toEqual(['chat.branches', 'chat.history']);
    expect(history.divert(conn, 'c', live(4))).toBe(false);
  });

  it('drops a surface that falls too far behind its page, to resync when it returns', async () => {
    const { history } = await world();
    const { conn, closed } = surface();
    history.watch(conn, { requestId: 'r', chatId: 'c' });
    for (let seq = 3; seq < 3 + CATCH_UP_BUFFER; seq++) history.divert(conn, 'c', live(seq));
    expect(closed).toEqual([]);
    history.divert(conn, 'c', live(5000));
    expect(closed).toEqual([1013]);
  });

  it('drops a surface and says so when the page cannot be read', async () => {
    const errors: unknown[] = [];
    const history = new ChatHistory({
      logger: { error: (...a: unknown[]) => void errors.push(a) },
      chatState: { open: async () => row, held: () => row, factsOf: emptyFacts },
      records: {
        page: () => Promise.reject(new Error('disk gone')),
        openRequests: async () => [],
      },
    });
    const { conn, closed } = surface();
    history.watch(conn, { requestId: 'r', chatId: 'c' });
    await vi.waitFor(() => expect(closed).toEqual([1011]));
    expect(errors).toHaveLength(1);
  });
});

describe('delivering a live entry', () => {
  const deliver = (conn: ConnectedSurface) =>
    fanOut(
      {
        logger: { debug: () => undefined, warn: () => undefined } as never,
        history: { divert: () => false },
        connections: { allConns: () => [conn], tap: () => undefined } as never,
      },
      live(9),
    );

  it('sends to a surface that is keeping up', () => {
    const { conn, sent } = surface();
    conn.watchedChats.add('c');
    deliver(conn);
    expect(seqs(sent)).toEqual([9]);
  });

  it('drops a surface with too much still unsent instead of queueing more', () => {
    const { conn, sent, closed } = surface({ bufferedAmount: SLOW_SURFACE_BYTES + 1 });
    conn.watchedChats.add('c');
    deliver(conn);
    expect(sent).toEqual([]);
    expect(closed).toEqual([1013]);
  });
});

describe("delivering a subagent chat's state", () => {
  const state = {
    type: 'chat.state',
    chatId: 'kid',
    subagentOf: 'c',
    permissionMode: 'auto',
    lastUpdated: 1,
  } as WireEvent;
  const deliver = (conns: ConnectedSurface[], tap: () => void) =>
    fanOut(
      {
        logger: { debug: () => undefined, warn: () => undefined } as never,
        history: { divert: () => false },
        connections: { allConns: () => conns, tap } as never,
      },
      state,
      true,
    );

  it('reaches only the surfaces that have the chat open, and no tap', () => {
    const watching = surface();
    watching.conn.watchedChats.add('kid');
    const other = surface();
    const tap = vi.fn();
    deliver([watching.conn, other.conn], tap);
    expect(watching.sent).toEqual([state]);
    expect(other.sent).toEqual([]);
    expect(tap).not.toHaveBeenCalled();
  });
});

describe('a page on its way to a surface', () => {
  it('stops at the byte cap and says there is more, so a frame crosses a thin link inside its patience', async () => {
    const { store: records } = await openStore();
    const big = Math.floor(HISTORY_PAGE_BYTES / 2) + 1000;
    await records.append(
      [0, 1, 2, 3].map((seq) => message('c', seq, { content: 'x'.repeat(big) })),
    );
    const history = new ChatHistory({
      logger: { error: () => undefined },
      chatState: { open: async () => row, held: () => row, factsOf: emptyFacts },
      records,
    });
    const { conn, sent } = surface();
    history.watch(conn, { requestId: 'r', chatId: 'c', after: -1, limit: 500 });
    await vi.waitFor(() => expect(sent.some((e) => e.type === 'chat.history')).toBe(true));
    const page = sent.find((e) => e.type === 'chat.history') as {
      entries: unknown[];
      more: boolean;
    };
    expect(page.entries).toHaveLength(1);
    expect(page.more).toBe(true);
  });
});
