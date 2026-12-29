import { describe, it, expect } from 'vitest';
import {
  scopeBytes,
  SESSION_HISTORY_SCOPES,
  sessionHistoryResultText,
  sessionHistorySub,
} from '../src/lib/sessionHistory.js';

const GB = 1024 ** 3;
const sizes = { active: 11.2 * GB, archived: 4.7 * GB, errored: 0.3 * GB, unreadable: 0 };

describe('session history copy', () => {
  it('offers the three scopes in order, each sized by what it would reach', () => {
    expect(SESSION_HISTORY_SCOPES.map((s) => s.scope)).toEqual([
      'archived',
      'archived-and-errored',
      'all-idle',
    ]);
    expect(scopeBytes(sizes, 'archived')).toBe(sizes.archived);
    expect(scopeBytes(sizes, 'archived-and-errored')).toBe(sizes.archived + sizes.errored);
    expect(scopeBytes(sizes, 'all-idle')).toBe(sizes.active + sizes.archived + sizes.errored);
  });

  it('says what the host stores, naming the host only when asked, and chats it could not read', () => {
    expect(sessionHistorySub(sizes)).toBe(
      'On this host: 16.2 GB. Active chats 11.2 GB, archived 4.7 GB, errored 307.2 MB.',
    );
    expect(sessionHistorySub(sizes, 'Studio')).toMatch(/^On Studio: 16.2 GB\./);
    expect(sessionHistorySub({ ...sizes, unreadable: 2 })).toMatch(/2 chats could not be read\.$/);
  });

  it('says what was freed, and why any chat was left', () => {
    expect(
      sessionHistoryResultText({ bytesFreed: 4.7 * GB, chatsCleared: 1, skipped: [] }),
    ).toEqual({
      freed: 'Freed 4.7 GB across 1 chat.',
    });
    expect(
      sessionHistoryResultText({
        bytesFreed: 0,
        chatsCleared: 0,
        skipped: [
          { chatId: 'a', reason: 'in_use' },
          { chatId: 'b', reason: 'in_use' },
          { chatId: 'c', reason: 'failed', message: 'x' },
        ],
      }).skipped,
    ).toBe('3 chats could not be cleared: 2 chats in use, 1 chat failed.');
  });
});
