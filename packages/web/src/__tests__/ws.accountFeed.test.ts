// The account feed and paged history (spec/05 § Loading, spec/03 § Chat
// history, § Account feed): against a server that runs the feed, the surface
// resumes it on connect, asks the server alone for history a page at a time,
// and never replays chat by chat.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PatchWs, CHAT_INDEX_STALE_EVENT, FEED_RECENT_CHATS, FOLLOW_SYNC_MS } from '../api/ws.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 1;
  sent: string[] = [];
  listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
  constructor(public url: string) {
    FakeWS.instances.push(this);
    queueMicrotask(() => this.emit('open', {}));
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  addEventListener(name: string, cb: (e: MessageEvent) => void): void {
    (this.listeners[name] ??= []).push(cb);
  }
  removeEventListener(): void {}
  emit(name: string, data: unknown): void {
    for (const cb of this.listeners[name] ?? []) cb(data as MessageEvent);
  }
  receive(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

const row = (chatId: string, lastUpdated: number, over: Record<string, unknown> = {}) => ({
  chatId,
  hostId: 'h1',
  permissionMode: 'bypassPermissions' as const,
  name: chatId,
  folder: 'f',
  chatStatus: { state: 'idle', since: 0 },
  status: 'active' as const,
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated,
  ...over,
});

const msg = (chatId: string, seq: number) => ({
  type: 'chat.message',
  chatId,
  seq,
  role: 'assistant',
  content: `m${seq}`,
});

async function connect(): Promise<{ ws: PatchWs; fake: FakeWS }> {
  const ws = new PatchWs('ws://test/ws');
  ws.connect();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  const fake = FakeWS.instances[FakeWS.instances.length - 1]!;
  fake.sent.length = 0;
  return { ws, fake };
}

beforeEach(() => {
  FakeWS.instances = [];
  (globalThis as unknown as { WebSocket: typeof FakeWS }).WebSocket = FakeWS;
  vi.useFakeTimers();
  useChatStore.getState()._reset();
  usePresenceStore.setState({ hosts: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

const frames = (fake: FakeWS, type: string): Array<Record<string, unknown>> =>
  fake.sent.map((s) => JSON.parse(s) as Record<string, unknown>).filter((f) => f['type'] === type);

const authOk = { type: 'auth.ok', accountId: 'a', surfaceId: 's', hosts: [], accountFeed: true };

describe('PatchWs with the account feed', () => {
  beforeEach(() => window.localStorage.removeItem('patch.feedPos'));

  it('resumes the feed on connect with the chats it holds, and asks for nothing chat by chat', async () => {
    const { ws, fake } = await connect();
    useChatStore.getState().hydrate([row('c1', 1), row('c2', 2)]);
    useChatStore.getState().applyEvents([msg('c1', 0), msg('c1', 4)] as never);
    ws.history.restore('c1', { first: 0, last: 4, atStart: true });
    window.localStorage.setItem('patch.feedPos', '7');
    fake.receive(authOk);
    expect(frames(fake, 'feed.resume')).toEqual([
      { type: 'feed.resume', after: 7, follow: [{ chatId: 'c1', after: 4 }] },
    ]);
    expect(frames(fake, 'chat.history_request')).toEqual([]);
    ws.close();
  });

  const page = (
    requestId: unknown,
    chatId: string,
    seqs: number[],
    more: boolean,
    through: number,
  ) => ({
    type: 'chat.history',
    requestId,
    chatId,
    entries: seqs.map((n) => msg(chatId, n)),
    more,
    through,
    pending: [],
    queued: [],
  });
  const seqsOf = (chatId: string) => useChatStore.getState().timelines[chatId]?.map((e) => e.seq);

  it('opens a chat on its last screen, then pages older entries as asked', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    ws.requestHistory('c1');
    const [ask] = frames(fake, 'chat.history_request');
    expect(ask).toMatchObject({ chatId: 'c1', limit: 100 });
    expect(ask).not.toHaveProperty('after');
    fake.receive(page(ask!['requestId'], 'c1', [8, 9], true, 9));
    vi.advanceTimersByTime(100);
    expect(seqsOf('c1')).toEqual([8, 9]);
    expect(ws.history.hasOlder('c1')).toBe(true);
    expect(useChatStore.getState().replaying['c1']).toBeUndefined();

    ws.loadEarlier('c1');
    const older = frames(fake, 'chat.history_request')[1];
    expect(older).toMatchObject({ chatId: 'c1', before: 8 });
    expect(ws.history.loadingEarlier('c1')).toBe(true);
    fake.receive(page(older!['requestId'], 'c1', [6, 7], false, 9));
    vi.advanceTimersByTime(100);
    expect(seqsOf('c1')).toEqual([6, 7, 8, 9]);
    expect(ws.history.hasOlder('c1')).toBe(false);
    expect(ws.history.loadingEarlier('c1')).toBe(false);
    ws.close();
  });

  it('a chat that only received live entries still opens on its last screen and loads older', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    fake.receive(msg('c1', 245));
    fake.receive(msg('c1', 246));
    vi.advanceTimersByTime(100);
    ws.requestHistory('c1');
    const [ask] = frames(fake, 'chat.history_request');
    expect(ask).not.toHaveProperty('after');
    fake.receive(page(ask!['requestId'], 'c1', [246 - 3, 246 - 2, 246 - 1, 246], true, 246));
    vi.advanceTimersByTime(100);
    expect(ws.history.hasOlder('c1')).toBe(true);
    ws.loadEarlier('c1');
    expect(frames(fake, 'chat.history_request')[1]).toMatchObject({ before: 243 });
    ws.close();
  });

  it('a gap in the middle of a chat is not skipped: a live entry past it does not move the cursor', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    ws.history.restore('c1', { first: 0, last: 10, atStart: true });
    fake.receive(msg('c1', 50));
    vi.advanceTimersByTime(100);
    ws.requestHistory('c1');
    expect(frames(fake, 'chat.history_request')[0]).toMatchObject({ after: 10 });
    ws.close();
  });

  it('a reload from a partial cache asks for what follows the cached span and pages older from its start', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    ws.history.restore('c1', { first: 40, last: 49, atStart: false });
    ws.requestHistory('c1');
    const [ask] = frames(fake, 'chat.history_request');
    expect(ask).toMatchObject({ chatId: 'c1', after: 49 });
    fake.receive(page(ask!['requestId'], 'c1', [50, 51], false, 51));
    vi.advanceTimersByTime(100);
    ws.loadEarlier('c1');
    expect(frames(fake, 'chat.history_request')[1]).toMatchObject({ before: 40 });
    ws.close();
  });

  it('an error row held before the chat is opened does not hide its history', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    fake.receive({
      type: 'chat.error',
      chatId: 'c1',
      seq: 500,
      error: { code: 'sdk_error', message: 'a turn failed' },
    });
    vi.advanceTimersByTime(100);
    ws.requestHistory('c1');
    expect(frames(fake, 'chat.history_request')[0]).not.toHaveProperty('after');
    ws.close();
  });

  it('a switched track forgets what was held and reads the new track from its last screen', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    ws.history.restore('c1', { first: 0, last: 30, atStart: true });
    useChatStore.getState().applyEvents([msg('c1', 30)] as never);
    ws.restartHistory('c1');
    expect(seqsOf('c1')).toEqual([]);
    expect(frames(fake, 'chat.history_request')[0]).not.toHaveProperty('after');
    ws.close();
  });

  it('a page asked for earlier that never comes does not leave loading stuck', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    ws.history.restore('c1', { first: 8, last: 9, atStart: false });
    ws.loadEarlier('c1');
    expect(ws.history.loadingEarlier('c1')).toBe(true);
    fake.emit('close', { code: 1006, reason: '' });
    expect(ws.history.loadingEarlier('c1')).toBe(false);

    const again = await connect();
    again.fake.receive(authOk);
    again.ws.history.restore('c1', { first: 8, last: 9, atStart: false });
    again.ws.loadEarlier('c1');
    expect(again.ws.history.loadingEarlier('c1')).toBe(true);
    again.fake.receive({
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'chat_not_found', message: 'no such chat' },
      seq: -1,
    });
    expect(again.ws.history.loadingEarlier('c1')).toBe(false);
    ws.close();
    again.ws.close();
  });

  it('catching up in pages continues from the last entry it was given, not from a reply still streaming', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    ws.history.restore('c1', { first: 0, last: 5, atStart: true });
    ws.requestHistory('c1');
    const [ask] = frames(fake, 'chat.history_request');
    expect(ask).toMatchObject({ chatId: 'c1', after: 5 });
    fake.receive({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 900, delta: 'typing' });
    fake.receive(msg('c1', 940));
    fake.receive(page(ask!['requestId'], 'c1', [6, 7], true, 950));
    vi.advanceTimersByTime(100);
    expect(frames(fake, 'chat.history_request')[1]).toMatchObject({ chatId: 'c1', after: 7 });
    ws.close();
  });

  it('takes a followed chat it held nothing of as its last screen, with older pages above', async () => {
    const { ws, fake } = await connect();
    useChatStore.getState().hydrate([row('c1', 1)]);
    useChatStore.getState().setActiveChat('c1');
    fake.receive(authOk);
    expect(frames(fake, 'feed.resume')[0]!['follow']).toEqual([{ chatId: 'c1', after: -1 }]);
    fake.receive(page('feed.last', 'c1', [98, 99], true, 99));
    vi.advanceTimersByTime(100);
    expect(seqsOf('c1')).toEqual([98, 99]);
    expect(ws.history.hasOlder('c1')).toBe(true);
    expect(frames(fake, 'chat.history_request')).toEqual([]);
    ws.close();
  });

  it('leaving every chat drops the watch on those not followed, so opening one asks again', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    ws.requestHistory('c1');
    fake.receive(page(frames(fake, 'chat.history_request')[0]!['requestId'], 'c1', [1], false, 1));
    ws.send({ type: 'chat.focus_change', chatId: null } as never);
    fake.receive(msg('c1', 2));
    vi.advanceTimersByTime(100);
    ws.requestHistory('c1');
    expect(frames(fake, 'chat.history_request')[1]).toMatchObject({ after: 1 });
    ws.close();
  });

  it('keeps the feed position it is sent, and reloads the index on a reset', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    useChatStore.getState().hydrate([row('c1', 1)]);
    fake.receive({
      type: 'chat.state',
      chatId: 'c1',
      hostId: 'h1',
      permissionMode: 'auto',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 2,
      feedPos: 12,
    });
    expect(window.localStorage.getItem('patch.feedPos')).toBe('12');
    let reloads = 0;
    const onStale = (): void => void (reloads += 1);
    window.addEventListener(CHAT_INDEX_STALE_EVENT, onStale);
    fake.receive({ type: 'feed.reset', feedPos: 30 });
    window.removeEventListener(CHAT_INDEX_STALE_EVENT, onStale);
    expect(reloads).toBe(1);
    expect(window.localStorage.getItem('patch.feedPos')).toBe('30');
    ws.close();
  });
});

// A chat that comes into the list while the surface is connected — unarchived
// on another device, or new — is followed at once, so its entries arrive live
// without its being opened (spec/03 § Account feed: a device sends feed.follow
// whenever its set changes).
describe('PatchWs follows chats as they come into the list', () => {
  beforeEach(() => window.localStorage.removeItem('patch.feedPos'));

  // As the server sends it: an entry of its chat index, with its feed position.
  const state = (chatId: string, status: string, lastUpdated = 5) => ({
    type: 'chat.state',
    ...row(chatId, lastUpdated, { status }),
    feedPos: lastUpdated,
  });
  const settle = (): void => {
    vi.advanceTimersByTime(FOLLOW_SYNC_MS + 50);
  };

  it('follows a chat unarchived on another device, and drops it if it is archived again', async () => {
    const { ws, fake } = await connect();
    useChatStore.getState().hydrate([row('c1', 1)]);
    fake.receive(authOk);
    expect(frames(fake, 'feed.resume')[0]!['follow']).toEqual([]);

    fake.receive(state('c-back', 'active'));
    settle();
    expect(frames(fake, 'feed.follow')).toEqual([
      { type: 'feed.follow', follow: [{ chatId: 'c-back', after: -1 }] },
    ]);

    // A later frame for it changes nothing.
    fake.receive(state('c-back', 'active', 6));
    settle();
    expect(frames(fake, 'feed.follow')).toHaveLength(1);

    fake.receive(state('c-back', 'archived', 7));
    settle();
    expect(frames(fake, 'feed.follow')[1]).toEqual({ type: 'feed.follow', follow: [] });
    ws.close();
  });

  it('follows a chat listed as archived that comes back, and a chat new to the account', async () => {
    const { ws, fake } = await connect();
    useChatStore.getState().hydrate([row('c-old', 1, { status: 'archived' })]);
    fake.receive(authOk);
    fake.receive(state('c-old', 'active'));
    fake.receive({ type: 'chat.spawned', chatId: 'c-new', hostId: 'h1', folder: 'f' });
    fake.receive(state('c-new', 'active', 8));
    settle();
    const [follow] = frames(fake, 'feed.follow');
    expect((follow!['follow'] as Array<{ chatId: string }>).map((f) => f.chatId).sort()).toEqual([
      'c-new',
      'c-old',
    ]);
    ws.close();
  });

  it('follows the chat opened, and sends nothing when the set is unchanged or before the resume', async () => {
    const { ws, fake } = await connect();
    useChatStore.getState().hydrate([row('c1', 1)]);
    // Before the feed is resumed there is no set to change.
    useChatStore.getState().setActiveChat('c1');
    settle();
    expect(frames(fake, 'feed.follow')).toEqual([]);
    fake.receive(authOk);
    expect(frames(fake, 'feed.resume')[0]!['follow']).toEqual([{ chatId: 'c1', after: -1 }]);
    useChatStore.getState().hydrate([row('c1', 2)]);
    settle();
    expect(frames(fake, 'feed.follow')).toEqual([]);
    useChatStore.getState().setActiveChat(null);
    settle();
    expect(frames(fake, 'feed.follow')).toEqual([{ type: 'feed.follow', follow: [] }]);
    ws.close();
  });

  it('keeps the newest arrivals only, and holds back while the socket is not open', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    for (let i = 0; i <= FEED_RECENT_CHATS; i++) fake.receive(state(`n${i}`, 'active', 10 + i));
    settle();
    const ids = (frames(fake, 'feed.follow')[0]!['follow'] as Array<{ chatId: string }>).map(
      (f) => f.chatId,
    );
    expect(ids).toHaveLength(FEED_RECENT_CHATS);
    expect(ids).not.toContain('n0');
    fake.readyState = 3;
    fake.receive(state('late', 'active', 99));
    settle();
    expect(frames(fake, 'feed.follow')).toHaveLength(1);
    ws.close();
  });

  it('close() stops a pending follow check', async () => {
    const { ws, fake } = await connect();
    fake.receive(authOk);
    fake.receive(state('c-back', 'active'));
    ws.close();
    settle();
    expect(frames(fake, 'feed.follow')).toEqual([]);
  });
});
