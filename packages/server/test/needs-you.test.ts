// A chat that needs the user is pushed to once for each ask, however long it waits and whatever it does meanwhile;
// never while snoozed (spec/09 § Waiting on you). Real roster and database, on a fake clock.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { ChatSummary, NotifyEvent, WireEvent } from '@patch/wire';
import { NeedsYouNotifier, noticeAllows } from '../src/notifications/needs-you.js';
import { NEEDS_YOU } from '../src/notifications/needs-you-ops.js';
import { stateRig, type StateRig } from './helpers/chat-state-rig.js';
import { hostSnapshot } from './support/turn-facts.js';

const quiet = pino({ level: 'silent' });
const pause = async (ms: number): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms));
const DAY = 24 * 60 * 60_000;

const item = (id: string, text: string, done = false) => ({ id, text, done });
const todo = (...items: ReturnType<typeof item>[]) => [
  { id: 'card1', kind: 'todo', title: 'Things to do', items, createdAt: 1 },
];

function frame(chatId: string, over: Record<string, unknown> = {}): WireEvent {
  return {
    type: 'chat.state',
    chatId,
    hostId: 'h1',
    folder: '/p',
    permissionMode: 'auto',
    lastUpdated: 1,
    status: 'active',
    name: 'Christmas list',
    ...over,
  } as WireEvent;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function rigWith(rig?: StateRig, requests: WireEvent[] = []) {
  const r = rig ?? (await stateRig());
  const pushed: NotifyEvent[] = [];
  const bell: NotifyEvent[] = [];
  const notifier = new NeedsYouNotifier({
    db: r.store.db,
    chats: r.state,
    router: { route: async (e: NotifyEvent) => void pushed.push(e) },
    openRequests: async () => requests,
    bell: (e) => void bell.push(e),
    isSilent: (row) => row.snoozedUntil !== null && row.snoozedUntil > Date.now(),
    logger: quiet,
  });
  notifier.start();
  const tell = async (chatId: string, facts: Parameters<typeof hostSnapshot>[1], over = {}) => {
    await r.observe({ type: 'chat.spawned', hostId: 'h1', chatId, folder: '/p' });
    await r.observe(hostSnapshot(chatId, facts));
    const f = frame(chatId, over);
    await r.observe(f);
    await r.state.settled();
    notifier.observe(f);
  };
  const asks = (chatId: string, decisions: ReturnType<typeof todo>, over = {}) =>
    tell(chatId, { declaredQuestion: true }, { decisions, ...over });
  const answered = (chatId: string) => tell(chatId, {});
  return { rig: r, notifier, pushed, bell, asks, answered, tell };
}

const list = todo(item('i1', 'Pay the label'), item('i2', 'Post the parcel'), item('i3', 'Rebook'));

describe('a chat that needs the user', () => {
  it('is pushed to once with its first item and how many more, and the bell hears it', async () => {
    const t = await rigWith();
    await t.asks('c1', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    expect(t.pushed[0]).toMatchObject({
      chatId: 'c1',
      kind: 'ask',
      needsYou: true,
      message: 'Christmas list needs you: Pay the label, and 2 more',
      cardId: 'card1',
    });
    expect(t.bell).toHaveLength(1);
    expect(t.bell[0]).toMatchObject({ cardId: 'card1' });
    await t.asks('c1', list);
    await pause(50);
    expect(t.pushed).toHaveLength(1);
  });

  it.each([
    ['Shop', 'Shop needs you: Permission: Bash · ls -la', true],
    ['x'.repeat(200), `${'x'.repeat(40)}… needs you: Permission: Bash · ls -la`, true],
    ['Shop \u202e', 'Shop ‹U+202E› needs you: Permission: Bash · ls -la', true],
    // Together these would be read as a link, and lose the command.
    ['[', '[ needs you: Permission: Bash · echo ](rm)', false],
  ])('a chat named %j cannot change how its request reads', async (name, message, approvable) => {
    const command = message.slice(message.indexOf('· ') + 2);
    const request = {
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: 'Bash', args: { command } },
    } as unknown as WireEvent;
    const t = await rigWith(undefined, [request]);
    await t.tell('c1', { declaredQuestion: true }, { name });
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    expect(t.pushed[0]!.message).toBe(message);
    expect(t.pushed[0]!.actions?.kind).toBe(approvable ? 'permission' : undefined);
  });

  it('is pushed again for a new ask, and not when an item is ticked', async () => {
    const t = await rigWith();
    await t.asks('c1', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await t.asks('c1', todo(item('i1', 'Pay the label', true), item('i2', 'Post the parcel')));
    await pause(50);
    expect(t.pushed).toHaveLength(1);
    await t.asks('c1', todo(item('i2', 'Post the parcel'), item('i4', 'Wrap it')));
    await vi.waitFor(() => expect(t.pushed).toHaveLength(2));
    await t.answered('c1');
    await pause(50);
    expect(t.pushed).toHaveLength(2);
  });

  it('is not pushed to again however long it waits', async () => {
    const t = await rigWith();
    await t.asks('c1', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await pause(DAY);
    expect(t.pushed).toHaveLength(1);
    expect(t.bell).toHaveLength(1);
  });

  it('is not pushed to again when it works on and stops with the same card open, only for a new one', async () => {
    const t = await rigWith();
    const working = { turns: [{ turnId: 't1', branchId: 'main' }], declaredQuestion: true };
    await t.asks('c1', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await t.tell('c1', working, { decisions: list });
    expect(t.rig.state.held('c1')?.chatStatus?.state).toBe('running');
    await pause(50);
    await t.asks('c1', list);
    await pause(50);
    expect(t.pushed).toHaveLength(1);
    await t.tell('c1', working, { decisions: list });
    await t.asks('c1', todo(item('i1', 'Pay the label'), item('i9', 'New thing')));
    await vi.waitFor(() => expect(t.pushed).toHaveLength(2));
    expect(t.pushed[1]!.message).toBe('Christmas list needs you: New thing, and 1 more');
  });

  it('is never pushed to while snoozed, and is when the snooze ends', async () => {
    const t = await rigWith();
    await t.asks('c1', list, { snoozedUntil: Date.now() + 100_000 });
    await pause(150);
    expect(t.pushed).toEqual([]);
    expect(t.bell).toEqual([]);
    await t.asks('c1', list, { snoozedUntil: null });
    await vi.waitFor(() => expect(t.pushed.length).toBeGreaterThanOrEqual(1));
    expect(t.pushed[0]!.message).toBe('Christmas list needs you: Pay the label, and 2 more');
  });

  it('is told afresh when the snooze ends', async () => {
    const t = await rigWith();
    await t.asks('c1', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await t.asks('c1', list, { snoozedUntil: Date.now() + 100_000 });
    await pause(200);
    expect(t.pushed).toHaveLength(1);
    await t.asks('c1', list, { snoozedUntil: null });
    await vi.waitFor(() => expect(t.pushed).toHaveLength(2));
  });

  it('is not told again when the host returns', async () => {
    const t = await rigWith();
    await t.asks('c1', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    await t.rig.markAway('h1', 'restarting');
    t.notifier.observe(frame('c1'));
    await t.rig.markAway('h1', null);
    t.notifier.observe(frame('c1'));
    await pause(50);
    expect(t.pushed).toHaveLength(1);
  });

  it('is not an error when the chat is answered while its requests are being read', async () => {
    const r = await stateRig();
    const errors: unknown[] = [];
    const logger = { warn: () => {}, error: (...a: unknown[]) => void errors.push(a) };
    const notifier = new NeedsYouNotifier({
      db: r.store.db,
      chats: r.state,
      router: { route: async () => {} },
      openRequests: async () => {
        await r.observe(hostSnapshot('c1', {}));
        await r.observe(frame('c1'));
        await r.state.settled();
        return [];
      },
      bell: () => {},
      isSilent: () => false,
      logger,
    });
    await r.observe({ type: 'chat.spawned', hostId: 'h1', chatId: 'c1', folder: '/p' });
    await r.observe(hostSnapshot('c1', { declaredQuestion: true }));
    const f = frame('c1');
    await r.observe(f);
    await r.state.settled();
    notifier.observe(f);
    await pause(50);
    expect(errors).toEqual([]);
  });

  it('is not pushed to when it is archived, or is a special thread', async () => {
    const t = await rigWith();
    await t.asks('c1', list, { status: 'archived' });
    await t.asks('thread_manager', list);
    await pause(50);
    expect(t.pushed).toEqual([]);
  });
});

describe('the saved rows', () => {
  it('survive a restart: the chat is not told again', async () => {
    const first = await rigWith();
    await first.asks('c1', list);
    await vi.waitFor(() => expect(first.pushed).toHaveLength(1));

    const second = await rigWith(first.rig);
    second.notifier.observe(frame('c1'));
    await pause(100);
    expect(second.pushed).toEqual([]);
  });

  it('are made again when one cannot be read: the chat is told afresh and the server carries on', async () => {
    const first = await rigWith();
    await first.asks('c1', list);
    await vi.waitFor(() => expect(first.pushed).toHaveLength(1));
    await first.rig.store.db.write(NEEDS_YOU.put, { chatId: 'c1', asks: 'not json' });

    const second = await rigWith(first.rig);
    second.notifier.observe(frame('c1'));
    await vi.waitFor(() => expect(second.pushed).toHaveLength(1));
  });

  it('are dropped when the chat was answered while the server was down', async () => {
    const first = await rigWith();
    await first.asks('c1', list);
    await vi.waitFor(() => expect(first.pushed).toHaveLength(1));
    await first.answered('c1');

    const second = await rigWith(first.rig);
    await pause(250);
    expect(second.pushed).toEqual([]);
  });
});

describe('an answer given on a notification', () => {
  const asked = (request: object): WireEvent[] => [
    { type: 'chat.permission_request', chatId: 'c1', requestId: 'r1', request } as WireEvent,
  ];
  const bash = asked({ tool: 'Bash', args: { command: 'ls -la' } });
  const question = asked({
    tool: 'AskUserQuestion',
    args: { questions: [{ header: 'h', question: 'Which?', options: [{ label: 'A' }] }] },
  });
  const sensitive = asked({
    tool: 'Bash',
    args: { command: 'ls -la' },
    sensitive: {
      actionId: 'x',
      area: 'jobs',
      title: 'Bash · ls -la',
      details: [],
      canAlways: false,
    },
  });
  const said = 'Shop needs you: Permission: Bash · ls -la';
  it.each([
    ['as first pushed', said, 'approve', bash, true],
    ['with others', `${said}, and 2 more`, 'approve', bash, true],
    ['a question', 'Shop needs you: Which?', 'approve_with_edits', question, true],
    ['other words', 'Shop needs you: Permission: Bash · ls', 'approve', bash, false],
    ['more words', `${said}. Safe`, 'approve', bash, false],
    ['a question, approved as a request', 'Shop needs you: Which?', 'approve', question, false],
    ['a request, answered as a question', said, 'approve_with_edits', bash, false],
    ['a sensitive action', said, 'approve', sensitive, false],
    ['a request no longer open', said, 'approve', [], false],
  ] as const)('%s', (_name, notice, decision, requests, allowed) => {
    const row = { name: 'Shop' } as ChatSummary;
    expect(noticeAllows(notice, { requestId: 'r1', decision }, row, requests)).toBe(allowed);
  });
});

describe('what the waiting chats ask', () => {
  const request = {
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId: 'r1',
    request: { tool: 'Bash', args: { command: 'ls -la' } },
  } as unknown as WireEvent;

  it('is each one asked first, in words an approval is taken on', async () => {
    const t = await rigWith(undefined, [request]);
    await t.tell('c1', { declaredQuestion: true }, { name: 'Shop' });
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    const [ask] = await t.notifier.waitingAsks();
    expect(ask).toEqual({
      chatId: 'c1',
      line: 'Permission: Bash · ls -la',
      notice: 'Shop needs you: Permission: Bash · ls -la',
      actions: { kind: 'permission', requestId: 'r1' },
    });
    const row = t.rig.state.held('c1')!;
    expect(
      noticeAllows(ask!.notice, { requestId: 'r1', decision: 'approve' }, row, [request]),
    ).toBe(true);
  });

  it('offers no approval when the name would change how the request reads', async () => {
    const link = { ...request, request: { tool: 'Bash', args: { command: 'echo ](rm)' } } };
    const t = await rigWith(undefined, [link as unknown as WireEvent]);
    await t.tell('c1', { declaredQuestion: true }, { name: '[' });
    await vi.waitFor(() => expect(t.pushed).toHaveLength(1));
    expect((await t.notifier.waitingAsks())[0]).not.toHaveProperty('actions');
  });

  it('leaves out a chat that no longer waits', async () => {
    const t = await rigWith();
    await t.asks('c1', list);
    await t.asks('c2', list);
    await vi.waitFor(() => expect(t.pushed).toHaveLength(2));
    await t.answered('c1');
    expect((await t.notifier.waitingAsks()).map((a) => a.chatId)).toEqual(['c2']);
  });
});

describe('many chats at once', () => {
  it('each get one push, in order', async () => {
    const t = await rigWith();
    for (let i = 0; i < 200; i++) await t.asks(`c${i}`, todo(item(`i${i}`, `question ${i}?`)));
    await vi.waitFor(() => expect(t.pushed).toHaveLength(200), { timeout: 20_000 });
    expect(t.pushed.map((e) => e.chatId)).toEqual(Array.from({ length: 200 }, (_, i) => `c${i}`));
  });
});
