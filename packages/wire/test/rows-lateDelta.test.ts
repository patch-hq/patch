// A streamed reply's delta that arrives after the reply's final message must not
// open a second in-flight copy of the same reply.

import { describe, it, expect } from 'vitest';
import { applyEvents, emptyRows, entriesOf } from '../src/rows/index.js';
import type { WireEvent } from '../src/index.js';

const fold = (events: unknown[]) =>
  entriesOf(applyEvents(emptyRows(), events as WireEvent[], {} as never).state);

describe('rows fold — late message_delta', () => {
  it('ignores a delta for a reply that already finished', () => {
    const entries = fold([
      { type: 'chat.message_delta', chatId: 'c', messageSeq: 6, delta: 'second bl' },
      { type: 'chat.message', chatId: 'c', seq: 6, role: 'assistant', content: 'second block' },
      { type: 'chat.message_delta', chatId: 'c', messageSeq: 6, delta: 'ock' },
    ]);
    expect(entries.map((e) => [e.seq, e.content, e.streaming === true])).toEqual([
      [6, 'second block', false],
    ]);
  });

  it('a delta replaces the reply from its offset, so the reply so far sent on reconnect is not doubled', () => {
    const entries = fold([
      { type: 'chat.message_delta', chatId: 'c', messageSeq: 6, delta: 'On Wickes', offset: 0 },
      { type: 'chat.message_delta', chatId: 'c', messageSeq: 6, delta: 'On Wickes and', offset: 0 },
      { type: 'chat.message_delta', chatId: 'c', messageSeq: 6, delta: ' B&Q', offset: 13 },
    ]);
    expect(entries.map((e) => [e.seq, e.content, e.streaming === true])).toEqual([
      [6, 'On Wickes and B&Q', true],
    ]);
  });
});
