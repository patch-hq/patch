import { describe, expect, it } from 'vitest';
import { LostChats } from '../src/lost-chats.js';

describe('LostChats.nextSeq', () => {
  it('numbers past an entry given out that the record does not hold yet', async () => {
    // The record still ends at 38: the entry at 39 is on its way to it.
    const lost = new LostChats({
      records: { nextSeq: async () => 39 },
      hostName: () => 'host',
    });
    const entry = await lost.entry({ chatId: 'c', localId: 'l', text: 'hi' });
    expect(entry.seq).toBe(39);
    // A host told to number on from here must not be given 39 again.
    expect(await lost.nextSeq('c')).toBe(40);
  });

  it('follows the record when it is ahead', async () => {
    const lost = new LostChats({ records: { nextSeq: async () => 50 }, hostName: () => 'h' });
    expect(await lost.nextSeq('c')).toBe(50);
  });
});
