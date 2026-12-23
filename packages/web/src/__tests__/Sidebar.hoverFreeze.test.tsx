// Nothing reorders while the pointer is over the chat list; the order catches
// up when it leaves (spec/14 § Sidebar ordering).

import { useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';

function rowFixture(overrides: Partial<ChatRow>): ChatRow {
  return {
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 1,
    ...overrides,
  } as ChatRow;
}

const order = (): string[] =>
  screen
    .getAllByTestId(/^chat-row-/)
    .map((el) => el.getAttribute('data-testid')!.replace('chat-row-', ''));

describe('Sidebar — hover freezes the order', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useListViewStore.setState({ chatSort: 'recent', groupSort: 'same-as-chats' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('holds positions while hovered and applies the new order on leave', () => {
    useChatStore
      .getState()
      .hydrate([
        rowFixture({ chatId: 'a', name: 'a', lastUserActivity: 200 }),
        rowFixture({ chatId: 'b', name: 'b', lastUserActivity: 100 }),
      ]);
    render(
      <MemoryRouter>
        <Sidebar />
      </MemoryRouter>,
    );
    expect(order()).toEqual(['a', 'b']);
    const list = screen.getByTestId('sb-scroll');
    fireEvent.mouseEnter(list);
    act(() => {
      useChatStore
        .getState()
        .hydrate([
          rowFixture({ chatId: 'a', name: 'a', lastUserActivity: 200 }),
          rowFixture({ chatId: 'b', name: 'b', lastUserActivity: 900 }),
        ]);
    });
    expect(order()).toEqual(['a', 'b']);
    fireEvent.mouseLeave(list);
    expect(order()).toEqual(['b', 'a']);
  });

  it('Needs you leads the list, and no row joins or leaves it under the pointer', () => {
    const waiting = { state: 'waiting_for_user' as const, since: 0 };
    const rows = (a: ChatRow['chatStatus'], b: ChatRow['chatStatus']): ChatRow[] => [
      rowFixture({ chatId: 'p', name: 'p', pinned: true, pinnedAt: 1, lastUserActivity: 300 }),
      rowFixture({ chatId: 'a', name: 'a', lastUserActivity: 200, chatStatus: a! }),
      rowFixture({ chatId: 'b', name: 'b', lastUserActivity: 100, chatStatus: b! }),
    ];
    const idle = { state: 'idle' as const, since: 0 };
    useChatStore.getState().hydrate(rows(idle, idle));
    render(
      <MemoryRouter>
        <Sidebar />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('status-section-needs-you')).toBeNull();
    expect(order()).toEqual(['p', 'a', 'b']);

    act(() => useChatStore.getState().hydrate(rows(idle, waiting)));
    expect(screen.getByTestId('status-section-needs-you')).toHaveTextContent('Needs you');
    expect(order()).toEqual(['b', 'p', 'a']);

    const list = screen.getByTestId('sb-scroll');
    fireEvent.mouseEnter(list);
    act(() => useChatStore.getState().hydrate(rows(waiting, idle)));
    expect(order()).toEqual(['b', 'p', 'a']);
    fireEvent.mouseLeave(list);
    expect(order()).toEqual(['a', 'p', 'b']);
  });
});
