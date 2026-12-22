import { describe, expect, it, vi } from 'vitest';
import type { ChatRow } from '@patch/client';
import { loadHandled, saveHandled } from '../lib/triageHandled.js';

const row = (chatId: string): ChatRow => ({ chatId }) as ChatRow;
const byId = (...rows: ChatRow[]): Record<string, ChatRow> =>
  Object.fromEntries(rows.map((r) => [r.chatId, r]));

describe('handled list', () => {
  it('round-trips through localStorage and forgets chats that are gone', () => {
    localStorage.clear();
    saveHandled({ a: 5, gone: 2 }, byId(row('a')));
    expect(loadHandled()).toEqual({ a: 5 });
  });
  it('starts over, loudly, when the record is unreadable', () => {
    localStorage.setItem('patch.triage.handled', '{not json');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(loadHandled()).toEqual({});
    expect(err).toHaveBeenCalled();
    expect(localStorage.getItem('patch.triage.handled')).toBeNull();
    err.mockRestore();
  });
});
