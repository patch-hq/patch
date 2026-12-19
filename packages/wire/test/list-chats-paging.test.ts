import { describe, expect, it } from 'vitest';
import {
  LIST_CHATS_DEFAULT_LIMIT,
  LIST_CHATS_MAX_LIMIT,
  PatchListChatsRequestEvent,
  PatchListChatsResponseEvent,
} from '../src/index.js';

const request = { type: 'patch.list_chats.request', sourceChatId: 'c' } as const;

describe('patch.list_chats paging', () => {
  it('still reads a request from a peer that does not page', () => {
    expect(PatchListChatsRequestEvent.parse(request)).toEqual(request);
  });

  it('takes a limit and a cursor', () => {
    const paged = { ...request, limit: 50, cursor: 'abc' };
    expect(PatchListChatsRequestEvent.parse(paged)).toEqual(paged);
  });

  it('bounds the page', () => {
    expect(() => PatchListChatsRequestEvent.parse({ ...request, limit: 0 })).toThrow();
    expect(() =>
      PatchListChatsRequestEvent.parse({ ...request, limit: LIST_CHATS_MAX_LIMIT + 1 }),
    ).toThrow();
    expect(LIST_CHATS_DEFAULT_LIMIT).toBeLessThanOrEqual(LIST_CHATS_MAX_LIMIT);
  });

  it('names the next page only when there is one', () => {
    const base = { type: 'patch.list_chats.response', sourceChatId: 'c', chatCount: 0, chats: [] };
    expect(PatchListChatsResponseEvent.parse(base)).toEqual(base);
    expect(PatchListChatsResponseEvent.parse({ ...base, next: 'n' }).next).toBe('n');
  });
});
