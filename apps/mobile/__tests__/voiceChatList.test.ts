import { describe, expect, it } from 'vitest';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { chatSubtitle, voiceChatList } from '../src/voice/chatList';
import { callWords } from '../src/voice/callWords';
import type { ChatRow } from '../src/stores/types';
import type { ChatEventEntry } from '../src/stores/chatStore';

const NOW = 1_000_000;
const row = (id: string, over: Partial<ChatRow> = {}): ChatRow =>
  ({
    chatId: id,
    name: id,
    hostId: 'h1',
    folder: '/work/garden',
    status: 'active',
    hidden: false,
    snoozedUntil: null,
    lastUpdated: 0,
    ...over,
  }) as ChatRow;

describe('voice chat list', () => {
  it('is latest activity first and leaves out hidden, snoozed, archived, deleted, continued and the Manager', () => {
    const rows = Object.fromEntries(
      [
        row('old', { lastUpdated: 1 }),
        row('new', { lastUpdated: 9 }),
        row('errored', { status: 'errored', lastUpdated: 5 }),
        row('hidden', { hidden: true, lastUpdated: 8 }),
        row('snoozed', { snoozedUntil: NOW + 1000, lastUpdated: 8 }),
        row('woke', { snoozedUntil: NOW - 1, lastUpdated: 3 }),
        row('archived', { status: 'archived', lastUpdated: 8 }),
        row('deleted', { status: 'deleted', lastUpdated: 8 }),
        row('continued', { continuedIn: 'new', lastUpdated: 8 }),
        row(SPECIAL_THREAD_IDS.manager, { lastUpdated: 10 }),
      ].map((r) => [r.chatId, r]),
    );
    expect(voiceChatList(rows, NOW).map((r) => r.chatId)).toEqual([
      'new',
      'errored',
      'woke',
      'old',
    ]);
  });

  it('names folder and host', () => {
    expect(chatSubtitle(row('a'), { h1: 'mac ' })).toBe('garden · mac');
    expect(chatSubtitle(row('a'), {})).toBe('garden');
  });
});

describe('words of this call', () => {
  const e = (over: Partial<ChatEventEntry>): ChatEventEntry =>
    ({ kind: 'message', role: 'user', content: 'hi', ...over }) as ChatEventEntry;
  it('keeps only messages after where the call began', () => {
    const timeline = [
      e({ seq: 3, content: 'before' }),
      e({ seq: 11, role: 'user', content: ' Which bed? ', key: 'a' }),
      e({ seq: 12, role: 'assistant', content: 'The back bed.', key: 'b' }),
      e({ seq: 13, role: 'system', content: 'sys' }),
      e({ seq: 14, role: 'assistant', content: '   ' }),
      e({ seq: 15, role: 'user', queued: true, content: 'queued' }),
      e({ seq: 16, role: 'assistant', content: 'old clock', messageAt: 5 }),
      e({ kind: 'tool_call', seq: 17 }),
      e({ role: 'user', content: 'sending', localId: 'l1' }),
    ];
    expect(callWords(timeline, { seq: 10, at: 100 })).toEqual([
      { key: 'a', who: 'you', text: 'Which bed?' },
      { key: 'b', who: 'them', text: 'The back bed.' },
      { key: 'l1', who: 'you', text: 'sending' },
    ]);
  });
});
