import { api as sharedApi } from '@patch/client';
// The sidebar side of snooze (spec/14 § Chat lifecycle → Snooze + Snoozed
// section): a chat snoozed into the future leaves the active list and lives in
// the collapsed Snoozed section with its wake time and an Unsnooze control; the
// moment its wake time passes it is simply back in the list — no event needed,
// because "snoozed" is derived from `snoozedUntil > now`.

import { useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';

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
      lastActivityAt: NOW,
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
      lastActivityAt: NOW,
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
    useListViewStore.setState({ filter: 'all', owed: {} });
    useUiStore.setState({ errors: [] });
    useUiStore.getState().setSearchQuery('');
    vi.spyOn(sharedApi, 'snoozeChat').mockResolvedValue(undefined as never);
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

  it('leaves a project’s snoozed chats off its section, with no row for them', () => {
    seed(NOW + 3_600_000);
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
        lastActivityAt: 1,
      },
    ]);
    store.applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'idle', since: 0 },
      lastUpdated: 2,
      lastActivityAt: 2,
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
      lastActivityAt: 3,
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
      lastActivityAt: 4,
      status: 'active',
      folder: '~/p',
      snoozedUntil: null,
    });
    expect(useChatStore.getState().chats['c1']?.snoozedUntil).toBe(null);
  });
});
