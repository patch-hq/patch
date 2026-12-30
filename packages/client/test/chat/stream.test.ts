import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addStep,
  CHAT_WINDOW,
  CHAT_WINDOW_SLACK,
  followChats,
  hostRefused,
  openChat,
  registerChatStream,
  FOLLOW_SYNC_MS,
  STORE_BATCH_MS,
  useChatStore,
  useDeckStore,
  type ChatFollow,
  type ChatStreamSurface,
  type RowInput,
} from '../../src/index.js';
import { device } from '../memory.js';
import { harness, type Harness } from '../connection/support.js';

const store = () => useChatStore.getState();
const row = (chatId: string): RowInput => ({
  chatId,
  name: chatId,
  hostId: 'h',
  folder: '/f',
  permissionMode: 'auto',
  status: 'active',
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated: 1,
  lastActivityAt: 1,
  chatStatus: { state: 'idle', since: 0 },
});
const message = (chatId: string, seq: number, content = `m${seq}`) => ({
  type: 'chat.message',
  chatId,
  seq,
  role: 'assistant',
  content,
});
const page = (requestId: string, chatId: string, entries: unknown[]) => ({
  type: 'chat.history',
  requestId,
  chatId,
  entries,
  more: false,
  through: 9,
  pending: [],
  queued: [],
});

describe('the chat stream', () => {
  let h: Harness;
  let surface: { [K in keyof ChatStreamSurface]-?: ReturnType<typeof vi.fn> };
  const requests = () => h.socket().frames.filter((f) => f.type === 'chat.history_request');

  beforeEach(() => {
    vi.useFakeTimers();
    store()._reset();
    store().hydrate([row('c1'), row('c2')]);
    h = harness();
    surface = {
      observe: vi.fn(),
      answered: vi.fn(),
      committed: vi.fn(),
      composerHasWords: vi.fn(() => false),
    };
    registerChatStream(h.conn, surface);
  });
  afterEach(() => vi.useRealTimers());

  it('commits a batch to the store and keeps what the device draws', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.receive(page(requests()[0]!.requestId as string, 'c1', [message('c1', 1)]));
    socket.receive(message('c1', 2));
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(store().timelines['c1']).toHaveLength(2);
    expect(surface.committed).toHaveBeenCalledTimes(2);
    expect(device.transcripts.get('c1')?.events).toHaveLength(2);
  });

  describe('an approval that ended while this device was away', () => {
    const asks = (requestId: string, seq: number, tool = 'Change a job') => ({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId,
      seq,
      request: { tool, args: {} },
    });
    const cards = () =>
      store()
        .timelines['c1']!.filter((e) => e.kind === 'permission')
        .map((e) => e.requestId);
    /** What the device holds: a dead card, a question, one still open, and one asked after the page was read. */
    const answered = (more: object = {}) => {
      const socket = h.greeted();
      h.conn.requestHistory('c1');
      for (const e of [
        message('c1', 1),
        asks('dead', 2),
        asks('question', 3, 'AskUserQuestion'),
        asks('open', 4),
        asks('newer', 10),
      ])
        socket.receive(e);
      vi.advanceTimersByTime(STORE_BATCH_MS);
      const asked = page(requests()[0]!.requestId as string, 'c1', []);
      socket.receive({ ...asked, open: ['open'], ...more });
    };

    it('leaves the chat when the server no longer lists it', () => {
      answered();
      expect(cards()).toEqual(['question', 'open', 'newer']);
    });

    it('stays while the server cannot say what is open', () => {
      answered({ open: undefined });
      expect(cards()).toEqual(['dead', 'question', 'open', 'newer']);
    });

    it('comes back when the server lists it again', () => {
      answered();
      h.conn.requestHistory('c1');
      const again = page(requests().at(-1)!.requestId as string, 'c1', []);
      h.socket().receive({ ...again, pending: [asks('dead', 2)], open: ['dead', 'open'] });
      expect(cards()).toEqual(['dead', 'question', 'open', 'newer']);
    });
  });

  describe('the cards a chat.state names', () => {
    const state = (lastUpdated: number, ...open: string[]) =>
      ({
        type: 'chat.state',
        chatId: 'c1',
        permissionMode: 'default',
        lastUpdated,
        lastActivityAt: lastUpdated,
        decisions: open.map((id) => ({ id, kind: 'yesno', title: id, createdAt: 1 })),
      }) as never;

    it('moves the deck on from a card that left, folding the dock when the composer has words', () => {
      const socket = h.greeted();
      surface.composerHasWords.mockImplementation((chatId: string) => chatId === 'c1');
      socket.receive(state(2, 'a', 'b'));
      vi.advanceTimersByTime(STORE_BATCH_MS);
      useDeckStore.getState().openCard('c1', 'a');
      socket.receive(state(3, 'b'));
      vi.advanceTimersByTime(STORE_BATCH_MS);
      expect(useDeckStore.getState().decks['c1']).toMatchObject({ open: false, currentId: 'b' });
    });

    it('leaves the dock open when the card that left is replaced and the composer is empty', () => {
      const socket = h.greeted();
      socket.receive(state(2, 'a', 'b'));
      vi.advanceTimersByTime(STORE_BATCH_MS);
      useDeckStore.getState().openCard('c1', 'a');
      socket.receive(state(3, 'b'));
      vi.advanceTimersByTime(STORE_BATCH_MS);
      expect(useDeckStore.getState().decks['c1']).toMatchObject({ open: true, currentId: 'b' });
    });
  });

  it('works with only what a surface must give', () => {
    const bare = harness();
    registerChatStream(bare.conn, { composerHasWords: () => false });
    const socket = bare.greeted();
    socket.receive(message('c1', 1));
    socket.receive({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'x', message: 'm' },
    });
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(store().timelines['c1']).toHaveLength(2);
  });

  it('stops replaying when the chat reports an error', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    expect(store().replaying).toEqual({ c1: true });
    socket.receive({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'x', message: 'm' },
    });
    h.conn.flush();
    expect(store().replaying).toEqual({});
    socket.receive({ type: 'chat.error', error: { code: 'x', message: 'm' } });
    h.conn.flush();
  });

  it('shows a refusal that names no chat, and says so', () => {
    const socket = h.greeted();
    const refused = vi.fn();
    const stop = hostRefused.subscribe(refused);
    socket.receive({
      type: 'chat.error',
      chatId: 'pending-spawn',
      error: { code: 'host_error', message: 'no' },
    });
    h.conn.flush();
    stop();
    expect(h.platform.report.error).toHaveBeenCalled();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('lets the surface drop an event before the batch', () => {
    const socket = h.greeted();
    surface.observe.mockReturnValue(false);
    socket.receive(message('c1', 1));
    vi.advanceTimersByTime(STORE_BATCH_MS);
    expect(store().timelines['c1'] ?? []).toHaveLength(0);
  });

  it('puts an answer given elsewhere on the card, after the request that made it', () => {
    const socket = h.greeted();
    socket.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 3,
      requestId: 'r',
      request: { tool: 'Bash', args: {} },
    });
    socket.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'r',
      approve: false,
    });
    socket.receive({ type: 'chat.permission_response', requestId: 'r', approve: true });
    expect(surface.answered).toHaveBeenCalledTimes(1);
    expect(surface.answered.mock.calls[0]![1]).toBe('deny');
    socket.receive({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'r2',
      approve: true,
      decision: 'approve',
    });
    expect(surface.answered.mock.calls[1]![1]).toBe('approve');
    expect(store().chats['c1']!.pendingPermissions).toEqual([]);
  });

  it.each([
    ['expired', { by: 'expiry' }],
    ['withdrawn', { withdrawn: true }],
    [undefined, {}],
  ] as const)(
    'keeps that a request nobody answered was %s, on the card and on the device',
    async (ended, how) => {
      const socket = h.greeted();
      await openChat(h.conn, 'c1');
      socket.receive({
        type: 'chat.permission_request',
        chatId: 'c1',
        seq: 3,
        requestId: 'gone',
        request: { tool: 'Bash', args: {} },
      });
      socket.receive({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'gone',
        approve: false,
        ...how,
      });
      const card = () => store().timelines['c1']?.find((e) => e.requestId === 'gone');
      expect(card()).toMatchObject({ permissionResolved: 'deny' });
      expect(card()?.permissionEnded).toBe(ended);
      expect(addStep([{ decision: 'deny' }], { decision: 'deny', ended })).toEqual(
        ended === undefined ? null : [{ decision: 'deny' }, { decision: 'deny', ended }],
      );
    },
  );

  it('moves a question to the deadline the host reset', () => {
    const socket = h.greeted();
    socket.receive({
      type: 'chat.permission_request',
      chatId: 'c1',
      seq: 3,
      requestId: 'r',
      request: { tool: 'AskUserQuestion', args: {} },
      expiry: { at: 1, windowMs: 1 },
    });
    h.conn.flush();
    socket.receive({
      type: 'chat.permission_expiry_update',
      seq: 4,
      chatId: 'c1',
      requestId: 'r',
      expiry: { at: 7, windowMs: 7 },
    });
    expect(store().timelines['c1']!.find((e) => e.kind === 'permission')?.permissionExpiry).toEqual(
      {
        at: 7,
        windowMs: 7,
      },
    );
  });

  it('caches a page for a chat nobody holds, and shows one that is held', () => {
    device.shown = new Set(['c1']);
    store().show('c1');
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    h.conn.requestHistory('c2');
    const [one, two] = requests().map((r) => r.requestId as string);
    socket.receive(page(one!, 'c1', [message('c1', 1)]));
    socket.receive(page(two!, 'c2', [message('c2', 1), message('c2', 2)]));
    expect(store().timelines['c1']).toHaveLength(1);
    expect(store().timelines['c2']).toBeUndefined();
    expect(store().chats['c2']!.lastSeq).toBe(2);
    expect(device.transcripts.get('c2')?.events).toHaveLength(2);
  });

  it('widens the window for older entries of a held chat', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.receive({
      ...page(requests()[0]!.requestId as string, 'c1', [message('c1', 5), message('c1', 6)]),
      more: true,
    });
    h.conn.loadEarlier('c1');
    const older = requests()[1]!;
    socket.receive({
      ...page(older.requestId as string, 'c1', [message('c1', 3), message('c1', 4)]),
      turnEnds: [{ turnId: 't', cause: 'stopped', seq: 6 }],
    });
    expect(store().timelines['c1']!.map((e) => e.seq)).toEqual([3, 4, 5, 6]);
    expect(store().replaying).toEqual({});
  });

  it('cuts a held chat back past its window and keeps the ledger to what is held', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    const entries = Array.from({ length: CHAT_WINDOW + CHAT_WINDOW_SLACK + 20 }, (_, i) =>
      message('c1', i + 1),
    );
    socket.receive(page(requests()[0]!.requestId as string, 'c1', entries));
    expect(h.conn.history.span('c1')!.first).toBeGreaterThan(1);
    expect(store().timelines['c1']!.length).toBeLessThanOrEqual(CHAT_WINDOW + CHAT_WINDOW_SLACK);
  });

  it('widens the window by the entries an older page brings, counting any without a seq', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.receive({
      ...page(requests()[0]!.requestId as string, 'c1', [message('c1', 5)]),
      more: true,
    });
    h.conn.loadEarlier('c1');
    socket.receive(
      page(requests()[1]!.requestId as string, 'c1', [
        message('c1', 4),
        { type: 'chat.running', chatId: 'c1', items: [] },
      ]),
    );
    expect(store().timelines['c1']!.length).toBeGreaterThanOrEqual(2);
  });

  it('drops the device copy when the track changes', () => {
    device.transcripts.set('c1', {
      events: [],
      span: { first: 1, last: 1, atStart: true },
      branchId: null,
      resolutions: [],
    });
    h.greeted();
    h.conn.restartHistory('c1');
    expect(device.transcripts.has('c1')).toBe(false);
  });

  it('forgets what was in flight when the current socket closes', () => {
    const socket = h.greeted();
    h.conn.requestHistory('c1');
    socket.drop();
    expect(store().replaying).toEqual({});
  });
});

describe('following chats', () => {
  let h: Harness;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const notify: { fn: (() => void) | null } = { fn: null };
  let ids: string[];
  let focused: string | null;
  const stopWatch = vi.fn();
  const follow: ChatFollow = {
    following: () => ids,
    focused: () => focused,
    watch: (n) => {
      notify.fn = n;
      return stopWatch;
    },
  };

  beforeEach(() => {
    store()._reset();
    store().hydrate([row('c1'), row('c2')]);
    ids = ['c2'];
    focused = null;
    h = harness();
    followChats(h.conn, follow);
  });

  it('names the chats the surface follows and every chat whose transcript it holds', () => {
    const socket = h.greeted();
    store().applyEvents([message('c1', 1), message('ghost', 1)] as never);
    vi.advanceTimersByTime(FOLLOW_SYNC_MS);
    const frame = JSON.stringify(socket.frames.filter((f) => f.type === 'feed.follow').pop());
    expect(frame).toContain('c1');
    expect(frame).toContain('c2');
    expect(frame).not.toContain('ghost');
  });

  it('tells the connection when what it follows changes, until the link stops', () => {
    h.greeted();
    const changed = vi.spyOn(h.conn, 'followChanged');
    store().applyEvents([message('c2', 1)] as never);
    expect(changed).toHaveBeenCalled();
    changed.mockClear();
    notify.fn!();
    expect(changed).toHaveBeenCalledTimes(1);
    h.conn.close();
    expect(stopWatch).toHaveBeenCalled();
  });
});

describe('opening a chat', () => {
  let h: Harness;
  beforeEach(() => {
    store()._reset();
    store().hydrate([row('c1')]);
    h = harness();
    registerChatStream(h.conn, { composerHasWords: () => false });
  });

  it('asks the server and paints nothing when the device holds nothing', async () => {
    h.greeted();
    expect(await openChat(h.conn, 'c1')).toBeNull();
    expect(h.socket().frames.some((f) => f.type === 'chat.history_request')).toBe(true);
  });

  it('cuts what the device holds to the window', async () => {
    const events = Array.from({ length: CHAT_WINDOW + CHAT_WINDOW_SLACK + 20 }, (_, i) =>
      message('c1', i + 1),
    );
    device.transcripts.set('c1', {
      events,
      span: { first: 1, last: events.length, atStart: true },
      branchId: null,
      resolutions: [],
    });
    h.greeted();
    await openChat(h.conn, 'c1');
    expect(h.conn.history.span('c1')!.first).toBeGreaterThan(1);
  });

  it('paints what the device holds, answers cached questions, then asks for what is newer', async () => {
    device.transcripts.set('c1', {
      events: [
        message('c1', 1),
        {
          type: 'chat.permission_request',
          chatId: 'c1',
          seq: 2,
          requestId: 'r',
          request: { tool: 'Bash', args: {} },
        },
      ],
      span: { first: 1, last: 2, atStart: true },
      branchId: 'b1',
      resolutions: [{ requestId: 'r', steps: [{ decision: 'approve' }] }],
    });
    h.greeted();
    expect(await openChat(h.conn, 'c1')).toBe('b1');
    expect(store().timelines['c1']).toHaveLength(2);
    expect(h.conn.history.span('c1')).toEqual({ first: 1, last: 2, atStart: true });
    const ask = h.socket().frames.find((f) => f.type === 'chat.history_request');
    expect(ask).toMatchObject({ chatId: 'c1' });
  });
});
