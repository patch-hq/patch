import { beforeEach, describe, expect, it } from 'vitest';
import { newRow, isListed, listedById, listedRows, useChatStore } from '../../src/index.js';
import { inboxQueue } from '../../src/lib/inboxQueue.js';

const ordinary = {
  ...newRow('chat', 'h1', '/f'),
  chatStatus: { state: 'idle' as const, since: 0 },
};
const subagent = { ...newRow('agent', 'h1', '/f'), subagentOf: 'chat' };

beforeEach(() => useChatStore.getState()._reset());

describe('a subagent is never listed', () => {
  it('is not a listed row, and is still held by id', () => {
    expect(isListed(ordinary)).toBe(true);
    expect(isListed(subagent)).toBe(false);
    const chats = { chat: ordinary, agent: subagent };
    expect(listedRows(chats)).toEqual([ordinary]);
    expect(Object.keys(listedById(chats))).toEqual(['chat']);
    useChatStore.getState().hydrate([]);
    expect(chats.agent).toBe(subagent);
  });

  it('never reaches the Inbox, finished or asking', () => {
    const finished = {
      ...subagent,
      statusKind: 'report' as const,
    };
    expect(inboxQueue({ agent: finished }, [], {}, new Set())).toEqual([]);
    expect(inboxQueue({ agent: finished }, [], {}, new Set(['agent']))).toEqual([]);
  });
});
