// A chat row highlight is driven by the store's `activeChatId`, which is also
// set while parked on a non-chat route (the Jobs skill-edit link opens a chat
// in the editor rail without leaving `/jobs/:id`). Left unguarded, the row
// stays lit after navigating to Jobs/Settings — the selected state should
// always show the page the user is actually on (spec/14 § Sidebar §7: the
// bottom nav row for the current page gets `active`).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { JSX } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore, resolvePane } from '../stores/layoutStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

function rowFixture(overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'c1',
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    name: 'a chat',
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: Date.now(),
    ...overrides,
  } as ChatRow;
}

function renderAt(path: string, ui: JSX.Element = <Sidebar />): void {
  render(
    <MemoryRouter initialEntries={[path]}>
      {ui}
      <ConfirmModal />
    </MemoryRouter>,
  );
}

describe('Sidebar selection tracks the page you are actually on', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, ...EXPERIMENTAL_ON, experimentalTriage: true },
    });
    window.localStorage.clear();
    useChatStore.getState()._reset();
    useLayoutStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useUiStore.getState().setArchivedOpen(false);
    useUiStore.getState().setDeletedOpen(false);
    useUiStore.getState().setAttentionOnly(false);
    useUiStore.setState({ forgottenFolders: [], errors: [] });
    useUiStore.getState().setSearchQuery('');
    useUiStore.getState().resolveConfirm(false);
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
    vi.spyOn(api, 'listChatsArchived').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsDeleted').mockResolvedValue({ chats: [], nextCursor: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('highlights the open chat row while actually on its /chats/:id route', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    useChatStore.getState().setActiveChat('r1');
    renderAt('/chats/r1');
    expect(screen.getByTestId('chat-row-r1')).toHaveClass('active');
  });

  it('drops the chat row highlight once the route is Settings, even with activeChatId still set', () => {
    // Mirrors the Jobs "Edit" skill link: it calls setActiveChat to drive the
    // editor rail without ever putting the router on a /chats/:id route.
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    useChatStore.getState().setActiveChat('r1');
    renderAt('/settings');
    expect(screen.getByTestId('chat-row-r1')).not.toHaveClass('active');
  });

  it('drops the chat row highlight once the route is Jobs, even with activeChatId still set', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    useChatStore.getState().setActiveChat('r1');
    renderAt('/jobs');
    expect(screen.getByTestId('chat-row-r1')).not.toHaveClass('active');
  });

  it('highlights the chat shown in the focused pane even when the URL is on another page', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' }), rowFixture({ chatId: 'r2' })]);
    useLayoutStore.getState().openTab({ kind: 'chat', chatId: 'r2' });
    useChatStore.getState().setActiveChat('r2');
    renderAt('/jobs');
    expect(screen.getByTestId('chat-row-r2')).toHaveClass('active');
    expect(screen.getByTestId('chat-row-r1')).not.toHaveClass('active');
  });

  it('marks the Settings bottom-nav row active while on /settings', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    renderAt('/settings');
    expect(screen.getByTestId('nav-settings')).toHaveClass('active');
    expect(screen.getByTestId('nav-jobs')).not.toHaveClass('active');
  });

  it('marks the Jobs bottom-nav row active while on /jobs', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    renderAt('/jobs');
    expect(screen.getByTestId('nav-jobs')).toHaveClass('active');
    expect(screen.getByTestId('nav-settings')).not.toHaveClass('active');
  });

  it('marks neither bottom-nav row active while on a chat route', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    useChatStore.getState().setActiveChat('r1');
    renderAt('/chats/r1');
    expect(screen.getByTestId('nav-jobs')).not.toHaveClass('active');
    expect(screen.getByTestId('nav-settings')).not.toHaveClass('active');
  });

  // spec/14 § Sidebar §7, § File browser — open without a chat: the Files row
  // opens the host files tab from ANY route, not just a chat.
  it('the Files row opens the host files tab', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    renderAt('/settings');
    expect(screen.getByTestId('nav-files')).not.toHaveClass('active');
    fireEvent.click(screen.getByTestId('nav-files'));
    const layout = useLayoutStore.getState();
    const pane = resolvePane(layout.root, layout.activePaneId);
    expect(pane.tabs.map((t) => t.descriptor)).toContainEqual({ kind: 'page', page: 'host-files' });
    expect(screen.getByTestId('nav-files')).toHaveClass('active');
  });

  it('lights only the focused tab even when the URL is still /pads', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    renderAt('/pads');
    expect(screen.getByTestId('nav-pads')).toHaveClass('active');
    fireEvent.click(screen.getByTestId('nav-files'));
    expect(screen.getByTestId('nav-files')).toHaveClass('active');
    expect(screen.getByTestId('nav-pads')).not.toHaveClass('active');
  });

  // The New chat page replaces the tab area, so the tab focused behind it
  // (Triage here) is out of sight and must not stay lit.
  it.each([
    ['triage', 'nav-triage'],
    ['jobs', 'nav-jobs'],
    ['settings', 'nav-settings'],
  ] as const)('lights nothing on New chat even with the %s tab focused behind it', (page, id) => {
    useLayoutStore.getState().openTab({ kind: 'page', page });
    renderAt('/chats/new');
    expect(screen.getByTestId(id)).not.toHaveClass('active');
  });

  it('lights Triage while its tab is the one on screen', () => {
    useLayoutStore.getState().openTab({ kind: 'page', page: 'triage' });
    renderAt('/triage');
    expect(screen.getByTestId('nav-triage')).toHaveClass('active');
  });

  it('leaves Triage out of the nav while its own switch is off', () => {
    usePreferencesStore.setState({
      preferences: {
        ...DEFAULT_PREFERENCES,
        ...EXPERIMENTAL_ON,
        experimentalTriage: false,
      },
    });
    renderAt('/');
    expect(screen.queryByTestId('nav-triage')).toBeNull();
  });

  describe('drawer dismissal after picking a page from the footer', () => {
    const setWidth = (w: number): void => {
      Object.defineProperty(window, 'innerWidth', { value: w, configurable: true, writable: true });
    };
    const original = window.innerWidth;
    afterEach(() => setWidth(original));

    it.each(['nav-files', 'nav-triage', 'nav-pads', 'nav-jobs', 'nav-settings'])(
      'collapses the narrow drawer when %s is clicked',
      (id) => {
        setWidth(500);
        useUiStore.getState().setSidebarCollapsed(false);
        renderAt('/');
        fireEvent.click(screen.getByTestId(id));
        expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      },
    );

    it('leaves the sidebar open at desktop width', () => {
      setWidth(1200);
      useUiStore.getState().setSidebarCollapsed(false);
      renderAt('/');
      fireEvent.click(screen.getByTestId('nav-settings'));
      expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    });
  });
});
