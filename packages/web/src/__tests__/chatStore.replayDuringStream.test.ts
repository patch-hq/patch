// A finished reply re-read while the next one streams (the running-chat resync,
// a reconnect catch-up) must not take over the streaming entry: that showed the
// finished reply twice and wiped the words still arriving.

import { describe, it, expect, beforeEach } from 'vitest';
import { useChatStore } from '../stores/chatStore.js';

const apply = (e: unknown): void => useChatStore.getState().applyEvent(e as never);
const reply = (seq: number, content: string) => ({
  type: 'chat.message',
  chatId: 'c1',
  seq,
  role: 'assistant',
  content,
});

describe('chatStore — a replayed reply while the next one streams', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    apply({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '~/p' });
  });

  it('keeps the finished reply once and the streaming one as it is', () => {
    apply(reply(4, 'first block'));
    apply({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 6, delta: 'second bl' });
    apply(reply(4, 'first block'));
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    expect(tl.map((e) => [e.seq, e.content, e.streaming === true])).toEqual([
      [4, 'first block', false],
      [6, 'second bl', true],
    ]);
    apply(reply(6, 'second block'));
    expect(
      (useChatStore.getState().timelines['c1'] ?? []).map((e) => [
        e.seq,
        e.content,
        e.streaming === true,
      ]),
    ).toEqual([
      [4, 'first block', false],
      [6, 'second block', false],
    ]);
  });

  it('adds an earlier reply it had missed alongside the streaming one, not over it', () => {
    apply({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 6, delta: 'second bl' });
    apply(reply(4, 'first block'));
    const tl = useChatStore.getState().timelines['c1'] ?? [];
    // A streaming entry sits at the end until it is committed.
    expect(tl.map((e) => [e.seq, e.content, e.streaming === true]).sort()).toEqual([
      [4, 'first block', false],
      [6, 'second bl', true],
    ]);
  });
});
