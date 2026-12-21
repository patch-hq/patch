// The chat list's preview and unread state for chats the phone has not
// subscribed to: they come from the roster and `chat.state`, not live messages.

import { deriveBadge } from '@patch/wire';
import { describe, it, expect, beforeEach } from 'vitest';
import { type RowInput, useChatStore } from '../../src/index.js';

const ENTRY: RowInput = {
  chatId: 'c1',
  name: 'Chat',
  hostId: 'd1',
  folder: '/f',
  chatStatus: { state: 'idle', since: 0 },
  permissionMode: 'auto',
  status: 'active',
  pinned: false,
  pinnedAt: null,
  lastUpdated: 1000,
  lastActivityAt: 1000,
  pendingWake: null,
  snoozedUntil: null,
};

beforeEach(() => useChatStore.getState()._reset());

describe('latest message without a subscription', () => {
  it('the roster supplies the preview and seq, so a chat answered since the read mark is unread', () => {
    useChatStore.getState().hydrate([
      {
        ...ENTRY,
        lastMessagePreview: 'first answer',
        lastSeq: 4,
        lastMessageSeq: 4,
        readSeq: 4,
      },
    ]);
    expect(deriveBadge(useChatStore.getState().chats['c1']!)).toBe('read');

    useChatStore.getState().hydrate([
      {
        ...ENTRY,
        lastMessagePreview: 'the agent replied',
        lastSeq: 6,
        lastMessageSeq: 6,
        readSeq: 4,
      },
    ]);
    const row = useChatStore.getState().chats['c1']!;
    expect(row.lastReply).toBe('the agent replied');
    expect(row.lastSeq).toBe(6);
    expect(deriveBadge(row)).toBe('done');
  });

  it('a chat.state carries the latest message and seq', () => {
    useChatStore.getState().hydrate([ENTRY]);
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'auto',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 2000,
      lastActivityAt: 2000,
      lastSeq: 9,
      lastMessagePreview: 'done and dusted',
    } as never);
    const row = useChatStore.getState().chats['c1']!;
    expect(row.lastReply).toBe('done and dusted');
    expect(row.lastSeq).toBe(9);
  });

  it('a frame that reaches less far than a live message does not replace its preview', () => {
    useChatStore.getState().hydrate([{ ...ENTRY, lastMessagePreview: 'old', lastSeq: 3 }]);
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'auto',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 2000,
      lastActivityAt: 2000,
      lastSeq: 2,
      lastMessagePreview: 'older still',
    } as never);
    expect(useChatStore.getState().chats['c1']!.lastReply).toBe('old');
  });

  it('an older server that sends neither field leaves the row as it was', () => {
    useChatStore.getState().hydrate([ENTRY]);
    expect(useChatStore.getState().chats['c1']!.lastReply).toBeNull();
    expect(useChatStore.getState().chats['c1']!.lastSeq).toBe(0);
  });
  // The Manager card and every row show the agent's last reply (the host's
  // `lastMessagePreview` rule), never what the person just said.
  it("the person's own message, sent or echoed back, never replaces the agent's reply", () => {
    useChatStore
      .getState()
      .hydrate([{ ...ENTRY, lastMessagePreview: 'the agent replied', lastSeq: 3 }]);
    useChatStore.getState().addLocalMessage('c1', 'my question', 'L1');
    expect(useChatStore.getState().chats['c1']!.lastReply).toBe('the agent replied');
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 4,
      role: 'user',
      content: 'my question',
    });
    expect(useChatStore.getState().chats['c1']!.lastReply).toBe('the agent replied');
    useChatStore.getState().applyEvents([
      { type: 'chat.message', chatId: 'c1', seq: 5, role: 'assistant', content: 'newer reply' },
      { type: 'chat.message', chatId: 'c1', seq: 6, role: 'user', content: 'and another' },
    ] as never);
    expect(useChatStore.getState().chats['c1']!.lastReply).toBe('newer reply');
  });
});
