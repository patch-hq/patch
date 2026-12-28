import { describe, expect, it } from 'vitest';
import { decode, encode } from '../src/codec.js';
import { ChatAccountRequestEvent } from '../src/events.js';

describe('chat.account_request', () => {
  it('round-trips an account and a null (by strategy)', () => {
    for (const id of ['a2', null]) {
      const ev: ChatAccountRequestEvent = {
        type: 'chat.account_request',
        chatId: 'c1',
        preferredAccountId: id,
      };
      expect(decode(encode(ev))).toEqual(ev);
    }
  });
  it('requires the field and rejects an empty id', () => {
    const base = { type: 'chat.account_request', chatId: 'c1' };
    expect(ChatAccountRequestEvent.safeParse(base).success).toBe(false);
    expect(ChatAccountRequestEvent.safeParse({ ...base, preferredAccountId: '' }).success).toBe(
      false,
    );
  });
});
