// What the sidebar lights is what the layout shows: a chat row for every chat on
// a visible tab, a bottom-nav row for the page in the focused tab. Nothing is read
// from the URL or from `chatStore.activeChatId` (spec/14 § Sidebar §7).

import { focusChat } from './helpers/focusChat.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { JSX } from 'react';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { openRef } from '../lib/open.js';
import { focusedRef } from '../model/select.js';
import type { Ref } from '../model/types.js';
import { Sidebar } from '../components/Sidebar.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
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

const chat = (chatId: string): Ref => ({ kind: 'chat', chatId });

function mount(ui: JSX.Element = <Sidebar />): void {
  render(
    <MemoryRouter>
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

  it('highlights the chat row of the chat in the focused tab', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' }), rowFixture({ chatId: 'r2' })]);
    openRef(chat('r1'));
    mount();
    expect(screen.getByTestId('chat-row-r1')).toHaveClass('active');
    expect(screen.getByTestId('chat-row-r2')).not.toHaveClass('active');
  });

  it('highlights a chat shown in another group too, but not one behind a tab', () => {
    useChatStore
      .getState()
      .hydrate([
        rowFixture({ chatId: 'r1' }),
        rowFixture({ chatId: 'r2' }),
        rowFixture({ chatId: 'r3' }),
      ]);
    openRef(chat('r1'));
    openRef(chat('r2'), 'side');
    openRef(chat('r3'), 'tab');
    openRef(chat('r2'), 'here');
    mount();
    expect(screen.getByTestId('chat-row-r1')).toHaveClass('active');
    expect(screen.getByTestId('chat-row-r2')).toHaveClass('active');
    expect(screen.getByTestId('chat-row-r3')).not.toHaveClass('active');
  });

  it('follows the layout as it changes', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' }), rowFixture({ chatId: 'r2' })]);
    openRef(chat('r1'));
    mount();
    act(() => openRef(chat('r2')));
    expect(screen.getByTestId('chat-row-r2')).toHaveClass('active');
    expect(screen.getByTestId('chat-row-r1')).not.toHaveClass('active');
  });

  it('does not light a chat row because chatStore.activeChatId is still set', () => {
    // The Jobs "Edit" skill link sets it to drive the editor rail while a job is shown.
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    focusChat('r1');
    openRef({ kind: 'jobs' });
    mount();
    expect(screen.getByTestId('chat-row-r1')).not.toHaveClass('active');
  });

  it.each([
    [{ kind: 'settings' }, 'nav-settings', 'nav-jobs'],
    [{ kind: 'jobs' }, 'nav-jobs', 'nav-settings'],
    [{ kind: 'job', jobId: 'j1' }, 'nav-jobs', 'nav-settings'],
    [{ kind: 'pad', padId: 'p1' }, 'nav-pads', 'nav-jobs'],
    [{ kind: 'triage' }, 'nav-triage', 'nav-jobs'],
  ] as const)('lights the nav row for the %j tab, and only that one', (ref, lit, unlit) => {
    openRef(ref);
    mount();
    expect(screen.getByTestId(lit)).toHaveClass('active');
    expect(screen.getByTestId(unlit)).not.toHaveClass('active');
  });

  it('lights no nav row while a chat is the focused tab', () => {
    useChatStore.getState().hydrate([rowFixture({ chatId: 'r1' })]);
    openRef(chat('r1'));
    mount();
    expect(screen.getByTestId('nav-jobs')).not.toHaveClass('active');
    expect(screen.getByTestId('nav-settings')).not.toHaveClass('active');
  });

  it('lights nothing for a page behind another tab', () => {
    openRef({ kind: 'jobs' });
    openRef({ kind: 'settings' }, 'tab');
    mount();
    expect(screen.getByTestId('nav-settings')).toHaveClass('active');
    expect(screen.getByTestId('nav-jobs')).not.toHaveClass('active');
  });

  // spec/14 § Sidebar §7, § File browser — open without a chat: the Files row
  // opens the host files tab from anywhere, not just a chat.
  it('the Files row opens the host files tab and lights up', () => {
    openRef({ kind: 'settings' });
    mount();
    expect(screen.getByTestId('nav-files')).not.toHaveClass('active');
    fireEvent.click(screen.getByTestId('nav-files'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'hostFiles' });
    expect(screen.getByTestId('nav-files')).toHaveClass('active');
  });

  it('a plain click on a nav row opens its page in the focused tab, not a new one', () => {
    openRef({ kind: 'pads' });
    mount();
    fireEvent.click(screen.getByTestId('nav-jobs'));
    expect(focusedRef(useLayoutStore.getState())).toEqual({ kind: 'jobs' });
    expect(screen.getByTestId('nav-pads')).not.toHaveClass('active');
  });

  it('right-clicking a nav row offers the four ways to open it', () => {
    mount();
    fireEvent.contextMenu(screen.getByTestId('nav-jobs'));
    expect(
      within(screen.getByTestId('open-menu'))
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Open', 'Open in new tab', 'Open to the side', 'Open in new window']);
  });

  it('leaves Triage out of the nav while its own switch is off', () => {
    usePreferencesStore.setState({
      preferences: {
        ...DEFAULT_PREFERENCES,
        ...EXPERIMENTAL_ON,
        experimentalTriage: false,
      },
    });
    mount();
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
        mount();
        fireEvent.click(screen.getByTestId(id));
        expect(useUiStore.getState().sidebarCollapsed).toBe(true);
      },
    );

    it('leaves the sidebar open at desktop width', () => {
      setWidth(1200);
      useUiStore.getState().setSidebarCollapsed(false);
      mount();
      fireEvent.click(screen.getByTestId('nav-settings'));
      expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    });
  });
});
