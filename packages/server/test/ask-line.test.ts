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

  it('a sensitive action says its title and is answered in the chat, where its card is read', () => {
    const sensitive = { title: 'Send a message to Garden' };
    expect(openAsks({} as ChatSummary, [request({ sensitive })])).toEqual([
      { key: 'r1', line: 'Permission: Send a message to Garden' },
    ]);
  });
});
