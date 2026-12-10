// Sidebar batch-mode integration (spec/14 § Batch mode, § Sidebar §1b).
//
// The sidebar's view dropdown sits at the top of the sidebar; picking Batch
// swaps the chat list for the batch panel. Membership is server-driven
// (spec/14 § Batch mode — auto-membership), so there is no per-row control
// here any more; `BatchPanel.test.tsx` covers the panel's own behaviour.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useBatchStore } from '../stores/batchStore.js';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

function seedChat(chatId: string, name: string): void {
  const row: ChatRow = {
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
    chatId,
    hostId: 'd1',
    permissionMode: 'bypassPermissions' as const,
    name,
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastUserActivity: 0,
    lastReadSeq: 5,
    preview: null,
    goal: null,
    goalProgress: null,
    lastGoal: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    pendingPermissions: [],
    lastSeq: 9, // done — unseen activity
    jobId: null,
    model: null,
    effort: null,
  };
  useChatStore.setState((s) => ({ chats: { ...s.chats, [chatId]: row } }));
}

function renderSidebar(): void {
  render(
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>,
  );
}

describe('Sidebar batch mode', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, ...EXPERIMENTAL_ON },
    });
    localStorage.clear();
    useChatStore.getState()._reset();
    useBatchStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useUiStore.getState().setAttentionOnly(false);
    vi.spyOn(api, 'listChatsArchived').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsDeleted').mockResolvedValue({ chats: [], nextCursor: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function selectBatch(): void {
    fireEvent.click(screen.getByTestId('sidebar-view-trigger'));
    fireEvent.click(screen.getByTestId('sidebar-view-option-batch'));
  }

  it('renders the sidebar view dropdown at the top', () => {
    seedChat('c0', 'a chat');
    renderSidebar();
    expect(screen.getByTestId('sidebar-view-menu')).toBeTruthy();
    expect(screen.getByTestId('sidebar-view-trigger')).toBeTruthy();
  });

  it('a regular chat row carries no batch toggle', () => {
    seedChat('c1', 'first chat');
    renderSidebar();
    expect(screen.queryByTestId('batch-toggle-c1')).toBeNull();
  });

  const running = {
    id: 'b1',
    startedAt: 0,
    checkIn: { type: 'time' as const, minutes: 20 as const },
    checkInAt: 20 * 60_000,
    members: ['c1'],
    checkedIn: false,
    openedMemberIds: [],
  };

  it('picking Batch with none running shows the start picker', () => {
    seedChat('c1', 'first chat');
    renderSidebar();
    expect(screen.queryByTestId('batch-panel')).toBeNull();
    selectBatch();
    expect(screen.getByTestId('batch-start')).toBeTruthy();
  });

  it('a running batch replaces the chat list and the view dropdown, whatever was chosen', () => {
    seedChat('c1', 'first chat');
    seedChat('c2', 'other chat');
    useBatchStore.setState({ batch: running, loaded: true });
    renderSidebar();
    expect(screen.getByTestId('batch-running')).toBeTruthy();
    expect(screen.getByTestId('batch-row-c1')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-view-menu')).toBeNull();
    expect(screen.queryByText('other chat')).toBeNull();
  });

  it('a running batch is not shown when the switch is off', () => {
    usePreferencesStore.setState({ preferences: { ...DEFAULT_PREFERENCES } });
    seedChat('c1', 'first chat');
    useBatchStore.setState({ batch: running, loaded: true });
    renderSidebar();
    expect(screen.queryByTestId('batch-panel')).toBeNull();
  });

  it('when the batch ends the store returns to the normal list, not the start picker', async () => {
    useBatchStore.setState({ batch: running, mode: 'batch', loaded: true });
    vi.spyOn(api, 'getBatch').mockResolvedValue({ batch: null, carryover: [] });
    await useBatchStore.getState().refresh();
    expect(useBatchStore.getState().mode).toBe('regular');
  });
});
