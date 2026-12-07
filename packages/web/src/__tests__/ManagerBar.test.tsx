import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { useChatStore } from '../stores/chatStore.js';
import { ManagerBar } from '../components/ManagerBar.js';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';

vi.mock('../routes/settings/ManagerPage.js', () => ({
  ManagerOptions: () => <div data-testid="options-stub" />,
}));

function row(disabled: boolean): ChatRow {
  return {
    chatId: 'thread_manager',
    hostId: 'd1',
    permissionMode: 'auto',
    name: 'Manager',
    folder: 'manager',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: true,
    pinnedAt: 1,
    disabled,
    lastUpdated: 0,
  } as ChatRow;
}

function mount(r: ChatRow): void {
  useChatStore.getState().hydrate([r]);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ManagerBar row={r} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ManagerBar', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('shows Auto manager on unless the Manager is disabled, and collapses the options', () => {
    mount(row(true));
    expect(screen.getByTestId('manager-auto')).not.toBeChecked();
    expect(screen.queryByTestId('options-stub')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('manager-options-toggle'));
    expect(screen.getByTestId('options-stub')).toBeInTheDocument();
  });

  it('turning Auto manager off disables the thread; a refusal puts it back', async () => {
    const spy = vi.spyOn(api, 'disableChat').mockRejectedValue(new Error('no'));
    mount(row(false));
    fireEvent.click(screen.getByTestId('manager-auto'));
    expect(spy).toHaveBeenCalledWith('thread_manager', true);
    await waitFor(() =>
      expect(useChatStore.getState().chats['thread_manager']?.disabled).toBe(false),
    );
  });
});
