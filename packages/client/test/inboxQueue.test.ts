import { describe, expect, it } from 'vitest';
import {
  awaitsReply,
  inboxIndex,
  inboxQueue,
  lastAssistantMessage,
  type ChatEventEntry,
  type ChatRow,
} from '../src/index.js';

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'd1',
    name: 'a chat',
    preview: null,
    statusKind: null,
    statusDeclared: null,
    todos: [],
    folder: '/w',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    disabled: false,
    lastUpdated: 1,
    lastSeq: 5,
    lastMessageSeq: 5,
    readSeq: 1,
    pendingPermissions: [],
    ...over,
  } as ChatRow;
}

const waitingChats = (
  chats: Record<string, ChatRow>,
  handled: Record<string, number>,
  shown?: ReadonlySet<string>,
): { chatId: string }[] => inboxQueue(chats, [], handled, shown);

const byId = (...rows: ChatRow[]): Record<string, ChatRow> =>
  Object.fromEntries(rows.map((r) => [r.chatId, r]));

describe('awaitsReply', () => {
  it('takes a finished, unread chat', () => {
    expect(awaitsReply(row())).toBe(true);
  });
  it('skips the Manager thread', () => {
    expect(awaitsReply(row({ chatId: 'thread_manager' }))).toBe(false);
  });
  it('skips a chat already read', () => {
    expect(awaitsReply(row({ readSeq: 5 }))).toBe(false);
  });
  it('skips a chat still working, archived or hidden', () => {
    expect(awaitsReply(row({ chatStatus: { state: 'running', since: 0 } }))).toBe(false);
    expect(awaitsReply(row({ status: 'archived' }))).toBe(false);
    expect(awaitsReply(row({ hidden: true }))).toBe(false);
  });
  it('skips a chat paused on a permission: a reply cannot grant it', () => {
    expect(
      awaitsReply(
        row({
          chatStatus: { state: 'waiting_for_user', since: 0 },
          pendingPermissions: [{ requestId: 'r' }] as ChatRow['pendingPermissions'],
        }),
      ),
    ).toBe(false);
  });
  it('keeps a declared question even once seen', () => {
    expect(
      awaitsReply(
        row({
          readSeq: 5,
          statusKind: 'question',
          statusDeclared: true,
          chatStatus: { state: 'waiting_for_user', since: 0 },
        }),
      ),
    ).toBe(true);
  });
});

describe('inboxQueue', () => {
  it('breaks a tie on the chat id', () => {
    const tied = byId(row({ chatId: 'b' }), row({ chatId: 'a' }));
    expect(waitingChats(tied, {}).map((r) => r.chatId)).toEqual(['a', 'b']);
  });
  it('orders oldest first so a new arrival lands at the end', () => {
    const q = waitingChats(
      byId(row({ chatId: 'b', lastUpdated: 20 }), row({ chatId: 'a', lastUpdated: 10 })),
      {},
    );
    expect(q.map((r) => r.chatId)).toEqual(['a', 'b']);
    const q2 = waitingChats(
      byId(
        row({ chatId: 'b', lastUpdated: 20 }),
        row({ chatId: 'a', lastUpdated: 10 }),
        row({ chatId: 'c', lastUpdated: 30 }),
      ),
      {},
    );
    expect(q2.map((r) => r.chatId)).toEqual(['a', 'b', 'c']);
  });
  it('drops an answered chat until newer output arrives', () => {
    const chats = byId(row({ chatId: 'a', lastSeq: 5, lastMessageSeq: 5 }));
    expect(waitingChats(chats, { a: 5 })).toEqual([]);
    const again = byId(row({ chatId: 'a', lastSeq: 9, lastMessageSeq: 9 }));
    expect(waitingChats(again, { a: 5 }).map((r) => r.chatId)).toEqual(['a']);
  });
});

describe('inboxQueue — cards already on the page', () => {
  it('keeps a shown chat once it has been read (opened beside the list to read it)', () => {
    const read = byId(row({ chatId: 'a', readSeq: 5 }));
    expect(waitingChats(read, {})).toEqual([]);
    expect(waitingChats(read, {}, new Set(['a'])).map((r) => r.chatId)).toEqual(['a']);
  });
  it('lets a shown chat go once it is running again, handled, hidden or archived', () => {
    const shown = new Set(['a']);
    const running = { chatStatus: { state: 'running' as const, since: 0 }, readSeq: 5 };
    expect(waitingChats(byId(row({ chatId: 'a', ...running })), {}, shown)).toEqual([]);
    expect(waitingChats(byId(row({ chatId: 'a' })), { a: 5 }, shown)).toEqual([]);
    const unknown = row({ chatId: 'a', chatStatus: undefined, readSeq: 5 });
    expect(waitingChats(byId(unknown), {}, shown)).toHaveLength(1);
    expect(waitingChats(byId(row({ chatId: 'a', hidden: true })), {}, shown)).toEqual([]);
    expect(waitingChats(byId(row({ chatId: 'a', status: 'archived' })), {}, shown)).toEqual([]);
  });
});

describe('lastAssistantMessage', () => {
  const m = (role: 'user' | 'assistant', content: string, seq: number): ChatEventEntry =>
    ({ kind: 'message', role, content, seq }) as ChatEventEntry;
  it('returns the last assistant message, skipping later user turns', () => {
    expect(
      lastAssistantMessage([m('assistant', 'one', 1), m('assistant', 'two', 2), m('user', 'q', 3)]),
    ).toBe('two');
  });
  it('is null when nothing has loaded', () => {
    expect(lastAssistantMessage(undefined)).toBeNull();
    expect(lastAssistantMessage([m('user', 'q', 1)])).toBeNull();
    expect(lastAssistantMessage([m('assistant', '', 1)])).toBeNull();
  });
});

describe('inboxQueue — decisions and reports', () => {
  const report = (id: string, chatId: string, createdAt: number) => ({
    id,
    chatId,
    title: id,
    body: '',
    createdAt,
  });
  const keys = (items: { key: string }[]): string[] => items.map((i) => i.key);
  const deciding = (over: Partial<ChatRow> = {}): ChatRow =>
    row({
      chatId: 'd',
      decisions: [{ id: 'x', kind: 'text', title: 'Q', createdAt: 15 }],
      ...over,
    } as Partial<ChatRow>);

  it('puts everything in one list by age', () => {
    const chats = byId(
      row({ chatId: 'a', lastUpdated: 10 }),
      deciding(),
      row({ chatId: 'b', lastUpdated: 20 }),
    );
    expect(keys(inboxQueue(chats, [report('r', 'z', 12)], {}))).toEqual([
      'chat:a',
      'chat:z',
      'decision:x',
      'chat:b',
    ]);
  });
  it('gives a chat with a report as well as a decision a card for each', () => {
    expect(keys(inboxQueue(byId(deciding()), [report('r', 'd', 1)], {}))).toEqual([
      'chat:d',
      'decision:x',
    ]);
  });
  it('gives a chat one card for all its reports, oldest first, though it was handled before', () => {
    const items = inboxQueue(
      byId(row({ chatId: 'a' })),
      [report('new', 'a', 9), report('old', 'a', 3)],
      { a: 5 },
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ at: 3, reports: [{ id: 'old' }, { id: 'new' }] });
  });
  it('holds its place by key, else takes what moved into it', () => {
    const items = inboxQueue(
      byId(row({ chatId: 'a', lastUpdated: 1 }), row({ chatId: 'b', lastUpdated: 2 })),
      [],
      {},
    );
    expect(inboxIndex(items, 'chat:b', 0)).toBe(1);
    expect(inboxIndex(items, 'chat:gone', 1)).toBe(1);
    expect(inboxIndex(items, 'chat:gone', 5)).toBe(1);
    expect(inboxIndex([], null, 3)).toBe(0);
  });
});
