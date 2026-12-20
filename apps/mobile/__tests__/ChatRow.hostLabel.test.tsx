// A Chats-tab row names its host when its title is shared with a chat on
// another host (spec/04 § Name); otherwise it carries no host.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, findHost, queryHost, byTestId, textOf } from './testUtils/render';
import { reportHost } from './testUtils/settingsFixtures';
import { ChatRowItem } from '../src/components/ChatRow';
import { type ChatRow as ChatRowT, useChatStore } from '@patch/client';
import { seedChats } from '@patch/client/testing';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { __resetRouterMock } from './stubs/expo-router';

/** A row drawn by its id from the store, as the list draws it. */
function show(row: ChatRowT): React.ReactElement {
  seedChats({ ...useChatStore.getState().chats, [row.chatId]: row });
  return <ChatRowItem chatId={row.chatId} />;
}

vi.mock('../src/components/ChatLongPressSheet', () => ({
  showChatLongPressSheet: vi.fn(),
  showChatSnoozeSheet: vi.fn(),
  showHiddenChat: vi.fn(),
  toggleArchive: vi.fn(),
  togglePin: vi.fn(),
  unsnoozeChat: vi.fn(),
}));

function makeRow(chatId: string, hostId: string, name = 'Fix login'): ChatRowT {
  return {
    chatId,
    hostId,
    name,
    folder: '/p',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 100,
    readSeq: 200,
    preview: 'hello',
    pendingPermissions: [],
    lastSeq: 1,
    lastMessageSeq: 1,
  };
}

function seed(...rows: ChatRowT[]): void {
  useActiveChatStore.setState({ activeChatId: null });
  seedChats(Object.fromEntries(rows.map((r) => [r.chatId, r])));
}

beforeEach(() => {
  __resetRouterMock();
  reportHost('d1', { hostName: 'Hetzner' });
  reportHost('d2', { hostName: 'Mac' });
});

describe('ChatRowItem — host label', () => {
  it('shows the host when the title also names a chat on another host', () => {
    const a = makeRow('c1', 'd1');
    const b = makeRow('c2', 'd2');
    seed(a, b);
    const r = renderRN(show(a));
    expect(textOf(findHost(r.root, byTestId('row-host-c1')))).toBe('Hetzner');
  });

  it('shows no host for a unique title or a same-host duplicate', () => {
    const a = makeRow('c1', 'd1');
    seed(a, makeRow('c2', 'd1'), makeRow('c3', 'd2', 'Other'));
    const r = renderRN(show(a));
    expect(queryHost(r.root, byTestId('row-host-c1'))).toBeNull();
  });
});
