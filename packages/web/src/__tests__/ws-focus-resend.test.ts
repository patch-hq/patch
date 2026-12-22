// spec/09 § Chat completion — the server's PresenceTracker replaces the whole
// record on every `auth.ok` (`online()`), so a reconnect silently wipes
// `lastFocusedChatId` until the surface navigates again. `auth.ok` must
// resend the currently-open chat itself so the desktop doorbell's
// focused-surface suppression doesn't go stale between navigations.

import { FakeSocket as FakeWS } from '@patch/client/testing';
import { installSocket, TEST_PROTOCOL } from './helpers/fakeSocket.js';
import { createWebConnection } from '../connection/index.js';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { useChatStore } from '@patch/client';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusChat } from './helpers/focusChat.js';

function focusFrames(fake: FakeWS): unknown[] {
  return fake.sent
    .map((s) => JSON.parse(s) as { type: string })
    .filter((f) => f.type === 'chat.focus_change');
}

describe('Connection — auth.ok resends the currently-open chat focus', () => {
  beforeEach(() => {
    installSocket();
  });
  afterEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c-open');
    useChatStore.getState().show('c-held');
    useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  });

  it('resends chat.focus_change for the chat already open when the socket (re)authenticates', async () => {
    focusChat('c-open');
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
    });
    expect(focusFrames(fake)).toContainEqual({ type: 'chat.focus_change', chatId: 'c-open' });
    ws.close();
  });

  it('resends chatId: null when no chat is open', async () => {
    focusChat(null);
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
    });
    expect(focusFrames(fake)).toContainEqual({ type: 'chat.focus_change', chatId: null });
    ws.close();
  });

  // The server treats `chat.focus_change {chatId: null}` as "unsubscribe from
  // everything" and clears the socket's watched chats — including the chat the
  // open-time replay had just subscribed. The pane then kept whatever it held
  // while the chat moved on. The replay must be (re)asked AFTER the focus
  // frame so the live subscription is real.
  it('follows the held chat after the focus frame, so the subscription survives', async () => {
    focusChat(null);
    useChatStore.getState().hydrate([
      {
        chatId: 'c-held',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'held',
        folder: 'foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
        lastActivityAt: 0,
        goalSet: null,
        reminder: null,
        pendingWake: null,
        todos: [],
      },
    ]);
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c-held',
      seq: 3,
      tool: 'Bash',
      args: {},
      callId: 'k1',
    });
    const ws = createWebConnection();
    ws.history.restore('c-held', { first: 3, last: 3, atStart: false });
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
    const types = fake.sent.map(
      (x) => JSON.parse(x) as { type: string; follow?: Array<{ chatId: string; after: number }> },
    );
    const focusAt = types.findIndex((f) => f.type === 'chat.focus_change');
    const resumeAfter = types.findIndex(
      (f, i) =>
        i > focusAt &&
        f.type === 'feed.resume' &&
        (f.follow ?? []).some((c) => c.chatId === 'c-held' && c.after === 3),
    );
    expect(focusAt).toBeGreaterThan(-1);
    expect(resumeAfter).toBeGreaterThan(focusAt);
    ws.close();
  });
});
