// The sidebar side of snooze (spec/14 § Chat lifecycle → Snooze + Snoozed
// section): a chat snoozed into the future leaves the active list and lives in
// the collapsed Snoozed section with its wake time and an Unsnooze control; the
// moment its wake time passes it is simply back in the list — no event needed,
// because "snoozed" is derived from `snoozedUntil > now`.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api } from '../api/rest.js';

const NOW = 1_700_000_000_000;

function seed(snoozedUntil: number | null, snoozeShown = false): void {
  useChatStore.getState().hydrate([
    {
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
      lastUpdated: NOW,
      ...(snoozedUntil !== null ? { snoozedUntil } : {}),
      ...(snoozeShown ? { snoozeShown } : {}),
    },
    {
      chatId: 'c2',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'another chat',
      folder: '~/proj',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: NOW,
    },
  ]);
}

function renderSidebar(): void {
  render(
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>,
  );
}

describe('Sidebar — snoozed chats', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useUiStore.getState().setArchivedOpen(false);
    useUiStore.getState().setDeletedOpen(false);
    useUiStore.getState().setSnoozedOpen(false);
    useUiStore.getState().setAttentionOnly(false);
    useUiStore.setState({ forgottenFolders: [], errors: [] });
    useUiStore.getState().setSearchQuery('');
    vi.spyOn(api, 'listChatsArchived').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsDeleted').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsSnoozed').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'snoozeChat').mockResolvedValue(undefined as never);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('hides a chat snoozed into the future from the active list', () => {
    seed(NOW + 60_000);
    renderSidebar();
    expect(screen.queryByTestId('chat-row-c1')).toBeNull();
    expect(screen.getByTestId('chat-row-c2')).toBeInTheDocument();
  });

  it('lists it under the Snoozed section, with its wake time and an Unsnooze', async () => {
    seed(NOW + 60_000);
    renderSidebar();
    fireEvent.click(screen.getByTestId('snoozed-toggle'));
    const section = await screen.findByTestId('snoozed-section');
    expect(section).toContainElement(screen.getByTestId('chat-row-c1'));
    expect(screen.getByTestId('snooze-when-c1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('unsnooze-btn-c1'));
    await waitFor(() => expect(api.snoozeChat).toHaveBeenCalledWith('c1', null));
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(null);
  });

  it('names the project’s snoozed chats on one row under it, which opens the Snoozed section', () => {
    seed(NOW + 3_600_000);
    renderSidebar();
    const projectRow = screen.getByTestId('folder-snoozed-~/proj');
    expect(projectRow).toHaveTextContent('1 snoozed');
    expect(projectRow).toHaveTextContent(/back \d\d:\d\d|back [A-Z][a-z]{2} /);
    fireEvent.click(projectRow);
    expect(useUiStore.getState().snoozedOpen).toBe(true);
  });

  it('says "back when done" when every snoozed chat is until done, and keeps a fully snoozed project', () => {
    useChatStore.getState().hydrate([
      ...['c1', 'c2'].map((chatId) => ({
        chatId,
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: chatId,
        folder: '~/proj',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active' as const,
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: NOW,
        snoozedUntil: 8_640_000_000_000_000,
      })),
    ]);
    renderSidebar();
    expect(screen.getByTestId('folder-snoozed-~/proj')).toHaveTextContent(
      '2 snoozedback when done',
    );
  });

  it('has no project row when nothing in it is snoozed', () => {
    seed(null);
    renderSidebar();
    expect(screen.queryByTestId('folder-snoozed-~/proj')).toBeNull();
  });

  it('draws a snoozed chat that needs the user in the active list with a quiet state line', () => {
    seed(8_640_000_000_000_000, true);
    renderSidebar();
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
    expect(screen.getByTestId('snooze-state-c1')).toHaveTextContent('snoozed until done');
    expect(screen.queryByTestId('folder-snoozed-~/proj')).toBeNull();
  });

  it('a snooze whose time has passed is back in the active list', () => {
    seed(NOW - 1);
    renderSidebar();
    expect(screen.getByTestId('chat-row-c1')).toBeInTheDocument();
  });

  it('an un-snoozed chat is not in the Snoozed section', async () => {
    seed(null);
    // The count is the server's total (spec/04 § Section counts), not a
    // measurement of the rendered list. Another snoozed chat keeps the icon.
    useChatStore
      .getState()
      .setSectionCounts({ hidden: 0, archived: 0, snoozed: 1, deleted: 0, automations: 0 });
    renderSidebar();
    fireEvent.click(screen.getByTestId('snoozed-toggle'));
    const section = await screen.findByTestId('snoozed-section');
    expect(section.querySelector('[data-testid="chat-row-c1"]')).toBeNull();
  });
});

describe('chatStore — snoozedUntil', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
  });

  it('applies snoozedUntil from chat.state, treating null as meaningful and absent as unchanged', () => {
    const store = useChatStore.getState();
    store.hydrate([
      {
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: null,
        folder: '~/p',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 1,
      },
    ]);
    store.applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 2,
      status: 'active',
      folder: '~/p',
      snoozedUntil: NOW + 1000,
    });
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(NOW + 1000);
    // Absent field ⇒ unchanged.
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'running', since: 0 },
      lastUpdated: 3,
      status: 'active',
      folder: '~/p',
    });
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(NOW + 1000);
    // Explicit null ⇒ cleared (the host's wake).
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 4,
      status: 'active',
      folder: '~/p',
      snoozedUntil: null,
    });
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(null);
  });
});
