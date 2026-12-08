// A new install's sidebar says what to do, rather than showing nothing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';
import { clearSharedAccounts, setSharedAccounts } from './presenceHelpers.js';

function renderSidebar(): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>,
  );
}

describe('Sidebar with no chats', () => {
  beforeEach(() => {
    localStorage.clear();
    useChatStore.getState()._reset();
    useChatStore.setState({ hydrated: true });
    usePresenceStore.getState().setConnection('connected');
    useUiStore.getState().setAttentionOnly(false);
    vi.spyOn(api, 'listChatsArchived').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsDeleted').mockResolvedValue({ chats: [], nextCursor: null });
  });
  afterEach(() => {
    cleanup();
    clearSharedAccounts();
    vi.restoreAllMocks();
  });

  it('says No chats yet with an icon, whether or not a provider is connected', () => {
    setSharedAccounts({ claude: [{ connected: false }], codex: [{ connected: false }] });
    const first = renderSidebar();
    expect(screen.getByTestId('sidebar-empty')).toHaveTextContent('No chats yet');
    expect(screen.getByTestId('sidebar-empty').querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('sidebar-empty').querySelector('a')).toBeNull();
    first.unmount();
    setSharedAccounts({ claude: [{ connected: true }] });
    renderSidebar();
    expect(screen.getByTestId('sidebar-empty')).toHaveTextContent('No chats yet');
  });

  it('hides the grouping and sort controls until there is a chat', () => {
    setSharedAccounts({ claude: [{ connected: true }] });
    renderSidebar();
    expect(document.querySelector('.sidebar-controls')).toBeNull();
  });

  it('treats the Manager thread alone as no chats', () => {
    setSharedAccounts({ claude: [{ connected: true }] });
    useChatStore.getState().hydrate([
      {
        chatId: 'thread_manager',
        hostId: 'd1',
        name: 'Manager',
        folder: '~/threads/manager',
        permissionMode: 'bypassPermissions',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 1,
        lastUserActivity: 1,
        jobId: null,
        model: null,
        effort: null,
        pendingWake: null,
        todos: [],
        snoozedUntil: null,
      },
    ]);
    renderSidebar();
    expect(screen.getByTestId('sidebar-empty')).toHaveTextContent('No chats yet');
    expect(document.querySelector('.sidebar-controls')).toBeNull();
  });
});
