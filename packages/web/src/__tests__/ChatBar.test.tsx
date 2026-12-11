// The bar at the top of a chat tab: where the chat runs, its tools and its ⋯ menu.
// spec/04 § Spawn: the same folder string on two hosts is two different directories,
// so a chat must say which host it is running on.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import { ChatBar } from '../components/ChatBar.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useChatStore } from '../stores/chatStore.js';
import type { ChatRow } from '../stores/types.js';
import { chat, group, layout } from './layoutFixtures.js';
import { clearHosts, reportHost } from './presenceHelpers.js';

function row(over: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'host-b',
    folder: '/work/proj',
    name: 'A chat',
    pinned: false,
    todos: [],
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    ...over,
  } as ChatRow;
}

const where = (): string => screen.getByTestId('chat-bar-where').textContent ?? '';

beforeEach(() => {
  clearHosts();
  useChatStore.getState()._reset();
  useLayoutStore.getState().load(layout(group('g1', [chat('c1')]), 'g1'));
});
afterEach(cleanup);

describe('where the chat runs', () => {
  it('names the folder and the host', () => {
    reportHost('host-b', { hostName: 'beta-box' });
    render(<ChatBar row={row()} />);
    expect(where()).toBe('proj · beta-box');
  });

  it('shows the host id while that host has not reported a name', () => {
    render(<ChatBar row={row({ hostId: 'host-unknown' })} />);
    expect(where()).toBe('proj · host-unknown');
  });

  it('names neither for the Manager, which is not tied to a folder', () => {
    render(<ChatBar row={row({ chatId: SPECIAL_THREAD_IDS.manager })} />);
    expect(where()).toBe('');
  });
});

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

  it('the ⋯ button opens the chat menu', () => {
    render(<ChatBar row={row()} />);
    fireEvent.click(screen.getByTestId('action-more'));
    expect(screen.getByTestId('head-menu')).toBeInTheDocument();
  });
});
