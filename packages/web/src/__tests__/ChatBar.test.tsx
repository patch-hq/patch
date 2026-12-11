// The bar at the top of a chat tab: its chips, its tools and its ⋯ menu.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { ChatBar } from '../components/ChatBar.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';
import { chat, group, layout } from './layoutFixtures.js';
import { clearHosts } from './presenceHelpers.js';

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'host-b',
    folder: '/work/proj',
    name: 'A chat',
    pinned: false,
    todos: [],
    goal: null,
    reminder: null,
    pendingWake: null,
    snoozedUntil: null,
    jobId: null,
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    ...over,
  } as ChatRow;
}

beforeEach(() => {
  clearHosts();
  useChatStore.getState()._reset();
  useLayoutStore.getState().load(layout(group('g1', [chat('c1')]), 'g1'));
});
afterEach(cleanup);

describe('the bar’s actions', () => {
  it('the Manager has a settings button that opens its page', () => {
    render(<ChatBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    fireEvent.click(screen.getByTestId('action-manager-settings'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'settings', page: 'manager' });
  });

  it('an ordinary chat offers archive; the Manager does not', () => {
    const { unmount } = render(<ChatBar row={row()} />);
    expect(screen.getByTestId('action-archive')).toBeInTheDocument();
    unmount();
    render(<ChatBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    expect(screen.queryByTestId('action-archive')).toBeNull();
  });

  it('reading aloud is in the ⋯ menu, not on the bar', () => {
    render(<ChatBar row={row()} />);
    expect(screen.queryByTestId('action-read-all')).toBeNull();
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu-read-all')).toBeInTheDocument();
  });

  it('the ⋯ button opens the chat menu', () => {
    render(<ChatBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu')).toBeInTheDocument();
  });
});
