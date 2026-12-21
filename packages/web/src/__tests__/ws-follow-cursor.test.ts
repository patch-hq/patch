// What the web surface asks the server to follow after a greeting (history cursor).

import { FakeSocket as FakeWS } from '@patch/client/testing';
import { installSocket, TEST_PROTOCOL } from './helpers/fakeSocket.js';
import { createWebConnection } from '../connection/index.js';
import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useChatStore } from '@patch/client';

describe('Connection history cursor (I1-d1/d2)', () => {
  beforeEach(() => {
    installSocket();
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-cold');
    useChatStore.getState().show('c-warm');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-cold');
    useChatStore.getState().show('c-warm');
  });

  it('follows the open chat from -1 when it has no rendered timeline (so seq 0 is not skipped)', async () => {
    // A chat from GET /api/chats carries no stream state — emptyRow seeds
    // lastSeq:0 but the timeline is empty. The feed's `after` is EXCLUSIVE,
    // so following from 0 would drop the seq-0 user message: -1 when the
    // surface has seen nothing. The chat is the OPEN one because a
    // metadata-only roster row is not followed on connect at all.
    useChatStore.getState().hydrate([
      {
        chatId: 'c-cold',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: null,
        folder: '~/x',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 1,
        lastActivityAt: 1,
      },
    ]);
    focusChat('c-cold');
    const ws = createWebConnection();
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.open();
    fake.receive({
      type: 'auth.ok',
      protocol: TEST_PROTOCOL,
      hosts: [],
      accountId: 'a',
      surfaceId: 's',
      accountFeed: true,
    });
    const resume = fake.sent
      .map(
        (s) => JSON.parse(s) as { type: string; follow?: Array<{ chatId: string; after: number }> },
      )
      .find((e) => e.type === 'feed.resume');
    expect(resume?.follow).toContainEqual({ chatId: 'c-cold', after: -1 });
    ws.close();
  });

  it('follows a chat it holds from the end of the span it holds', async () => {
    useChatStore.getState().hydrate([
      {
        chatId: 'c-warm',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: null,
        folder: '~/x',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 1,
        lastActivityAt: 1,
      },
    ]);
    // Render durable seq 0 and 1.
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-warm',
      seq: 0,
      role: 'user',
      content: 'hi',
      ts: 1,
    } as never);
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c-warm',
      seq: 1,
      role: 'assistant',
      content: 'yo',
      ts: 2,
    } as never);
    const ws = createWebConnection();
    ws.history.restore('c-warm', { first: 0, last: 1, atStart: true });
    ws.connect();
    await Promise.resolve();
    const fake = FakeWS.instances[0]!;
    fake.open();
    fake.receive({
      type: 'auth.ok',
      protocol: TEST_PROTOCOL,
      hosts: [],
      accountId: 'a',
      surfaceId: 's',
      accountFeed: true,
    });
    const resume = fake.sent
      .map(
        (s) => JSON.parse(s) as { type: string; follow?: Array<{ chatId: string; after: number }> },
      )
      .find((e) => e.type === 'feed.resume');
    expect(resume?.follow).toContainEqual({ chatId: 'c-warm', after: 1 });
    ws.close();
  });
});
