// MiniSidebar — the status-dot rail the sidebar becomes when dragged narrow
// (Todoist, Patch Updates: "patch mini sidebar … just shows status dots … so
// you can go up and down without having the whole thing open").

import type { JSX } from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { MiniSidebar } from '../components/MiniSidebar.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useBatchStore } from '../stores/batchStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { SPECIAL_THREAD_IDS } from '@patch/wire';
import type { ChatRow } from '../stores/types.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

function row(chatId: string, over: Partial<ChatRow> = {}): ChatRow {
  const now = Date.now();
  return {
    chatId,
    name: `Chat ${chatId}`,
    hostId: 'd1',
    folder: '/home/x/proj',
    chatStatus: { state: 'idle', since: 0 },
    permissionMode: 'bypassPermissions',
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: now,
    lastUserActivity: now,
    pendingPermissions: [],
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
    jobId: null,
    model: null,
    lastSeq: 0,
    lastReadSeq: 0,
    preview: null,
    goal: null,
    goalProgress: null,
    lastGoal: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: false,
    ...over,
  } as ChatRow;
}

function Where(): JSX.Element {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

function mount(): void {
  render(
    <MemoryRouter initialEntries={['/chats/a']}>
      <MiniSidebar />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('MiniSidebar', () => {
  beforeEach(() => {
    useUiStore.setState({ sidebarMini: true });
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES });
    useChatStore.setState({
      chats: {
        a: row('a', { chatStatus: { state: 'running', since: 0 } }),
        b: row('b'),
      },
      folderRoster: [],
      activeChatId: 'a',
    } as never);
  });
  afterEach(cleanup);

  it('shows a dot for the Manager only while experimental features are on', () => {
    const manager = row(SPECIAL_THREAD_IDS.manager, { name: 'manager', pinned: true, pinnedAt: 1 });
    useChatStore.setState({ chats: { a: row('a'), [manager.chatId]: manager } } as never);
    mount();
    expect(screen.queryByTestId(`mini-row-${manager.chatId}`)).toBeNull();
    cleanup();
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, ...EXPERIMENTAL_ON },
    });
    mount();
    expect(screen.getByTestId(`mini-row-${manager.chatId}`)).toBeInTheDocument();
  });

  it('draws one status dot per chat, named by the chat as its tooltip', () => {
    mount();
    expect(screen.getByTestId('mini-row-a')).toHaveAttribute('title', 'Chat a');
    expect(
      screen.getByTestId('mini-row-a').querySelector('[data-testid="badge-working"]'),
    ).not.toBeNull();
    expect(screen.getByTestId('mini-row-b')).toBeInTheDocument();
    expect(screen.queryByText('Chat a')).not.toBeInTheDocument();
  });

  it('marks the open chat and navigates when another is clicked', () => {
    mount();
    expect(screen.getByTestId('mini-row-a')).toHaveClass('active');
    fireEvent.click(screen.getByTestId('mini-row-b'));
    expect(screen.getByTestId('where')).toHaveTextContent('/chats/b');
  });

  it('the expand control restores the full sidebar', () => {
    mount();
    fireEvent.click(screen.getByTestId('mini-expand'));
    expect(useUiStore.getState().sidebarMini).toBe(false);
  });

  describe('while a batch runs', () => {
    beforeEach(() => {
      usePreferencesStore.setState({
        preferences: { ...DEFAULT_PREFERENCES, ...EXPERIMENTAL_ON },
      });
      useBatchStore.setState({
        batch: {
          id: 'b1',
          startedAt: 0,
          checkIn: { type: 'time', minutes: 20 },
          checkInAt: 20 * 60_000,
          members: ['a'],
          checkedIn: false,
          openedMemberIds: [],
        },
        loaded: true,
      });
    });
    afterEach(() => useBatchStore.getState()._reset());

    it('shows a batch item instead of the chat dots, and it expands the sidebar', () => {
      mount();
      expect(screen.getByTestId('mini-batch')).toHaveAttribute('title', 'Batch running');
      expect(screen.queryByTestId('mini-row-a')).toBeNull();
      fireEvent.click(screen.getByTestId('mini-batch'));
      expect(useUiStore.getState().sidebarMini).toBe(false);
    });

    it('shows nothing batch-related with the switch off', () => {
      usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES });
      mount();
      expect(screen.queryByTestId('mini-batch')).toBeNull();
      expect(screen.getByTestId('mini-row-a')).toBeInTheDocument();
    });
  });
});
