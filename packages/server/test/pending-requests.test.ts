// What a chat is waiting on a person for (spec/04 § History): one rule, used by
// surfaces' history and by `patch_peek` / `patch_history`.

import { describe, it, expect } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { chatHistory, peekChat } from '../src/agent-reads.js';
import { ChatLogStore } from '../src/chat-log-store.js';
import { ChatRegistry } from '../src/chat-registry.js';
import { pendingRequests } from '../src/pending-requests.js';

const logger = pino({ level: 'silent' });

const ask = (requestId: string, tool: string, branchId?: string): WireEvent =>
  ({
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId,
    request: { tool, args: {} },
    ...(branchId !== undefined ? { branchId } : {}),
  }) as WireEvent;

function world(state: string) {
  const chatRegistry = new ChatRegistry();
  const chatLogStore = new ChatLogStore({ logger });
  chatRegistry.observe({
    type: 'chat.spawned',
    chatId: 'c1',
    hostId: 'host-b',
    folder: '/work/c1',
  } as WireEvent);
  chatLogStore.notePermission(ask('q1', 'AskUserQuestion'));
  chatLogStore.notePermission(ask('p1', 'Bash'));
  const row = { ...chatRegistry.get('c1')!, chatStatus: { state } } as never;
  return { chatRegistry, chatLogStore, row };
}

const ids = (events: WireEvent[]): string[] =>
  events.map((e) => (e as { requestId: string }).requestId);

describe('pendingRequests', () => {
  it('keeps a question open and an approval only while the chat waits on it', () => {
    const idle = world('idle');
    expect(ids(pendingRequests(idle.chatLogStore, 'c1', idle.row))).toEqual(['q1']);
    const waiting = world('waiting_for_user');
    expect(ids(pendingRequests(waiting.chatLogStore, 'c1', waiting.row))).toEqual(['q1', 'p1']);
  });

  it('answers once a request is resolved', () => {
    const w = world('waiting_for_user');
    w.chatLogStore.notePermission({
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'q1',
      approve: true,
    } as WireEvent);
    expect(ids(pendingRequests(w.chatLogStore, 'c1', w.row))).toEqual(['p1']);
  });

  it('is empty for a chat with nothing open', () => {
    const store = new ChatLogStore({ logger });
    expect(pendingRequests(store, 'nobody', undefined)).toEqual([]);
  });
});

describe('what an agent reads of a chat that is waiting', () => {
  it('shows the open question in peek and in every history page', () => {
    const w = world('idle');
    const peek = peekChat(w, 'c1');
    expect(peek.ok && ids(peek.result.pending as WireEvent[])).toEqual(['q1']);
    const history = chatHistory(w, 'c1', 0, 1);
    expect(history.ok && ids(history.result.pending)).toEqual(['q1']);
  });

  it('names no host in peek: the chat status says whether it is reachable', () => {
    const out = peekChat(world('idle'), 'c1');
    expect(out.ok && 'hostId' in out.result.chat_state).toBe(false);
    expect(out.ok && 'hostOnline' in out.result.chat_state).toBe(false);
  });
});
