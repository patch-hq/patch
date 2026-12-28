// spec/07 § Voice replies in the chat, spec/14 and 15 — a message's place is
// its seq, whenever it arrives, and a spoken reply is one message at its seq
// that later writes change in place.

import { describe, it, expect, beforeEach } from 'vitest';
import { useChatStore } from '@patch/client';

const say = (role: 'user' | 'assistant', seq: number, content: string) =>
  useChatStore.getState().applyEvent({ type: 'chat.message', chatId: 'c1', role, content, seq });
const rows = () =>
  (useChatStore.getState().timelines['c1'] ?? [])
    .filter((e) => e.kind === 'message')
    .map((e) => [e.seq, e.content]);

beforeEach(() => {
  useChatStore.getState()._reset();
  useChatStore.getState().show('c1');
});

describe('chatStore — order is the seq', () => {
  it('a reply that finishes after a later agent message keeps its own seq and place', () => {
    say('user', 1, 'hi');
    say('assistant', 2, '[voice • web] first words');
    say('assistant', 3, 'agent message');
    say('assistant', 2, '[voice • web] first words and the rest');
    expect(rows()).toEqual([
      [1, 'hi'],
      [2, 'first words and the rest'],
      [3, 'agent message'],
    ]);
  });

  it('an older message arriving late is placed by its seq', () => {
    say('assistant', 5, 'e');
    say('assistant', 3, 'c');
    say('assistant', 4, 'd');
    expect(rows().map((r) => r[0])).toEqual([3, 4, 5]);
  });

  it('a cut changes the same message in place with the cut mark and adds none', () => {
    say('user', 1, 'tell me a story');
    say('assistant', 2, '[voice • web] Once upon a time there was a very long story.');
    say('assistant', 3, 'agent message');
    say('assistant', 2, '[voice • web] Once upon a time…');
    expect(rows()).toEqual([
      [1, 'tell me a story'],
      [2, 'Once upon a time…'],
      [3, 'agent message'],
    ]);
  });

  it('the user’s spoken words are one message that grows in place from their first words', () => {
    say('user', 1, '[voice • web] what is');
    say('assistant', 2, 'agent message');
    say('user', 1, '[voice • web] what is a nebula');
    expect(rows()).toEqual([
      [1, 'what is a nebula'],
      [2, 'agent message'],
    ]);
    expect(useChatStore.getState().timelines['c1']?.[0]?.voice).toBe(true);
  });

  it('a typed user message keeps its text when another arrives at its seq', () => {
    say('user', 1, 'typed one');
    say('user', 1, 'typed two');
    expect(rows().map((r) => r[1])).toContain('typed one');
  });

  it('paragraph breaks in a reply survive', () => {
    say('assistant', 2, '[voice • web] One.\n\nTwo.');
    expect(rows()).toEqual([[2, 'One.\n\nTwo.']]);
  });
});

const snapshotRow = (
  chatId: string,
  lastUserActivity: number | undefined,
  lastUpdated = 5_000,
) => ({
  chatId,
  name: chatId,
  hostId: 'h',
  folder: '/p',
  permissionMode: 'auto' as const,
  chatStatus: { state: 'idle', since: 0 },
  status: 'active' as const,
  pinned: false,
  pinnedAt: null,
  disabled: false,
  lastUpdated,
  lastActivityAt: lastUpdated,
  jobId: null,
  ...(lastUserActivity !== undefined ? { lastUserActivity } : {}),
});

describe('sidebar sort key from REST snapshots', () => {
  beforeEach(() => useChatStore.getState()._reset());

  it('hydrate keeps the snapshot value', () => {
    useChatStore.getState().hydrate([snapshotRow('a', 1_000)]);
    expect(useChatStore.getState().chats['a']!.lastUserActivity).toBe(1_000);
  });

  it('a snapshot older than the live value does not pull the row back down', () => {
    useChatStore.getState().hydrate([snapshotRow('a', 1_000)]);
    useChatStore.getState().hydrate([snapshotRow('a', 2_000)]);
    useChatStore.getState().hydrate([snapshotRow('a', 1_000)]);
    expect(useChatStore.getState().chats['a']!.lastUserActivity).toBe(2_000);
  });

  it('mergeChats carries it too', () => {
    useChatStore.getState().hydrate([]);
    useChatStore.getState().mergeChats([snapshotRow('b', 3_000)]);
    expect(useChatStore.getState().chats['b']!.lastUserActivity).toBe(3_000);
  });
});
