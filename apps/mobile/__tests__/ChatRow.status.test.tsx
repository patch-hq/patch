// A Chats-tab row says the server's status in the shared words (spec/05 § Chat
// status), and the state outranks the unread dot.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, textOf } from './testUtils/render';
import { reportHost } from './testUtils/settingsFixtures';
import { ChatRowItem } from '../src/components/ChatRow';
import { type ChatRow as ChatRowT, useChatStore } from '@patch/client';
import { __resetRouterMock } from './stubs/expo-router';

/** A row drawn by its id from the store, as the list draws it. */
function show(row: ChatRowT): React.ReactElement {
  useChatStore.setState({ chats: { ...useChatStore.getState().chats, [row.chatId]: row } });
  return <ChatRowItem chatId={row.chatId} />;
}

vi.mock('../src/components/ChatLongPressSheet', () => ({
  showChatLongPressSheet: vi.fn(),
  showChatSnoozeSheet: vi.fn(),
}));

function makeRow(state: string, reason?: string): ChatRowT {
  return {
    chatId: 'c1',
    hostId: 'd1',
    name: 'Fix login',
    folder: '/p',
    chatStatus: {
      state,
      since: 0,
      ...(reason ? { reason } : {}),
      ...(state.startsWith('host_') || state === 'queued_offline'
        ? {
            away: state === 'host_restarting' ? ('restarting' as const) : ('offline' as const),
            awaySince: 1,
            hostName: 'Mac',
          }
        : {}),
    },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 100,
    readSeq: 1,
    preview: 'hello',
    pendingPermissions: [],
    lastSeq: 9,
    lastMessageSeq: 9,
  } as ChatRowT;
}

beforeEach(() => {
  __resetRouterMock();
  reportHost('d1', { hostName: 'Mac' });
});

describe('ChatRowItem — server status label', () => {
  it.each([
    ['host_offline', undefined, 'Mac is offline'],
    ['queued_offline', undefined, 'Mac is offline'],
    ['failed', 'auth', 'Failed'],
    ['failed', 'held_message_expired', 'Not sent'],
  ])('%s %s reads %s', (state, reason, text) => {
    const row = makeRow(state, reason);
    useChatStore.setState({ activeChatId: null, chats: { c1: row } });
    const r = renderRN(show(row));
    expect(textOf(findHost(r.root, byTestId('row-status-c1')))).toBe(text);
  });

  it('draws an updating chat as its icon alone, with no text', () => {
    const row = makeRow('host_restarting');
    useChatStore.setState({ activeChatId: null, chats: { c1: row } });
    const r = renderRN(show(row));
    expect(queryHost(r.root, byTestId('row-status-c1'))).toBeNull();
    expect(queryHost(r.root, byTestId('badge-away'))).not.toBeNull();
  });

  it('draws the away icon, not the unread dot, for an away chat with unread output', () => {
    const row = makeRow('host_offline');
    useChatStore.setState({ activeChatId: null, chats: { c1: row } });
    const r = renderRN(show(row));
    expect(queryHost(r.root, byTestId('badge-away'))).not.toBeNull();
    expect(queryHost(r.root, byTestId('badge-done'))).toBeNull();
  });

  it('shows the usual preview for an idle chat', () => {
    const row = makeRow('idle');
    useChatStore.setState({ activeChatId: null, chats: { c1: row } });
    const r = renderRN(show(row));
    expect(queryHost(r.root, byTestId('row-status-c1'))).toBeNull();
  });
});
