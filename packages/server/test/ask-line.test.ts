import { describe, expect, it } from 'vitest';
import type { ChatSummary, WireEvent } from '@patch/wire';
import { openAsks } from '../src/notifications/ask-line.js';

const request = (over: object): WireEvent =>
  ({
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId: 'r1',
    request: { tool: 'Bash', description: 'Run the tests', ...over },
  }) as never;

describe('what a push says a chat is asking', () => {
  it('a tool can be answered from the notification', () => {
    expect(openAsks({} as ChatSummary, [request({})])).toEqual([
      {
        key: 'r1',
        line: 'Permission: Run the tests',
        actions: { kind: 'permission', requestId: 'r1' },
      },
    ]);
  });

  it('an open card names itself, and so does each item left on a to-do card', () => {
    const row = {
      decisions: [
        { id: 'k1', kind: 'yesno', title: 'Merge it?', createdAt: 1 },
        {
          id: 'k2',
          kind: 'todo',
          title: 'Away',
          createdAt: 2,
          items: [
            { id: 'i1', text: 'Post it', done: false },
            { id: 'i2', text: 'Pay', done: true },
          ],
        },
      ],
    } as unknown as ChatSummary;
    expect(openAsks(row, [])).toEqual([
      { key: 'card:k1', line: 'Merge it?', cardId: 'k1' },
      { key: 'item:i1', line: 'Post it', cardId: 'k2' },
    ]);
  });

  it('a sensitive action says its title and is answered in the chat, where its card is read', () => {
    const sensitive = { title: 'Send a message to Garden' };
    expect(openAsks({} as ChatSummary, [request({ sensitive })])).toEqual([
      { key: 'r1', line: 'Permission: Send a message to Garden' },
    ]);
  });
});
