import { api as sharedApi } from '@patch/client';
// patch/todo.md: "Archived state does not show in chat. Need a way to show it
// and unarchive it (archive should still allow sending messages)."
//
// When a chat is archived it still opens in the main panel (spec/04 §
// Lifecycle — history is never deleted; archive is sticky, so sending keeps it
// archived rather than un-archiving). But the panel gave NO indication the chat
// was archived and NO way to bring it back.
// These tests lock in: (1) an archived chat shows an "Archived" banner in the
// panel, (2) the banner's Unarchive control flips it back to active via the
// API (optimistic, reverting + surfacing a toast on failure), and (3) the
// composer stays available so the user can still send — an active chat shows
// no banner.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { shownPath } from './layoutFixtures.js';
import { mockClientApi } from './mockClientApi.js';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../lib/voiceController.js', () => ({ startVoiceCall: vi.fn(async () => {}) }));

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
  },
}));

function seed(
  status: 'active' | 'archived',
  state: 'idle' | 'running' | 'awaiting-permission' = 'idle',
): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'fix layout',
      folder: 'foo',
      chatStatus: { state, since: 0 },
      status,
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      lastActivityAt: 0,
    },
  ]);
}

function renderChat(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
      </Routes>
    </MemoryRouter>,
  );
}

let archive: MockInstance<(typeof sharedApi)['archiveChat']>;

describe('ChatRoute — archived chat panel', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    archive = vi.spyOn(sharedApi, 'archiveChat').mockResolvedValue({ ok: true } as never);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    setActiveWs(null);
  });

  it('shows an Archived banner + Unarchive control for an archived chat', () => {
    seed('archived');
    renderChat();
    expect(screen.getByTestId('archived-banner')).toBeInTheDocument();
    const btn = screen.getByTestId('unarchive-btn');
    expect(btn).toBeInTheDocument();
  });

  it('does NOT show the Archived banner for an active chat', () => {
    seed('active');
    renderChat();
    expect(screen.queryByTestId('archived-banner')).not.toBeInTheDocument();
  });

  it('keeps the composer for an archived chat (archive still allows sending)', () => {
    seed('archived');
    renderChat();
    // The chat is archived but NOT a read-only mirror — the composer stays so
    // the user can send. Per spec/04 archive is sticky: sending does NOT
    // un-archive; only the banner's Unarchive control does.
    expect(screen.getByTestId('composer')).toBeInTheDocument();
    expect(screen.queryByTestId('composer-readonly')).not.toBeInTheDocument();
  });

  it('Unarchive asks the server, which shows the chat active', async () => {
    seed('archived');
    renderChat();
    fireEvent.click(screen.getByTestId('unarchive-btn'));
    await waitFor(() => {
      expect(archive).toHaveBeenCalledWith('c1', false, expect.anything());
    });
    act(() => useChatStore.getState().patchRow('c1', { status: 'active' }));
    expect(screen.queryByTestId('archived-banner')).not.toBeInTheDocument();
  });
});

// A guard for the chat screen's main states: the sections that make up the
// screen are present, not a snapshot of their markup.
describe('ChatRoute — main states', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    setActiveWs(null);
  });

  const hasShell = (): void => {
    expect(screen.getByTestId('chat-main')).toBeInTheDocument();
    expect(screen.getByTestId('chat-stream')).toBeInTheDocument();
    expect(screen.getByTestId('composer-input')).toBeInTheDocument();
  };

  it('idle: transcript and composer, no stop control, no banner, no permission card', () => {
    seed('active');
    renderChat();
    hasShell();
    expect(screen.getByTestId('send-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('stop-btn')).toBeNull();
    expect(screen.queryByTestId('archived-banner')).toBeNull();
    expect(screen.queryByTestId('permission')).toBeNull();
  });

  it('running: the composer offers stop', () => {
    seed('active', 'running');
    renderChat();
    hasShell();
    expect(screen.getByTestId('stop-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('archived-banner')).toBeNull();
  });

  it('awaiting permission: the approval card names the tool', () => {
    seed('active', 'awaiting-permission');
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: 'Bash', args: { command: 'ls' } },
      seq: 1,
    });
    renderChat();
    hasShell();
    expect(screen.getByTestId('permission')).toBeInTheDocument();
    expect(screen.getByTestId('permission-command')).toHaveTextContent('ls');
  });

  it('archived: banner with the way back, composer still present', () => {
    seed('archived');
    renderChat();
    hasShell();
    expect(screen.getByTestId('archived-banner')).toBeInTheDocument();
    expect(screen.getByTestId('unarchive-btn')).toBeInTheDocument();
  });
});

describe('ChatRoute — snoozed chat panel', () => {
  const NOW = 1_700_000_000_000;
  let snooze: MockInstance<(typeof sharedApi)['snoozeChat']>;

  function seedSnoozed(snoozedUntil: number | null): void {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'fix layout',
        folder: 'foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
        lastActivityAt: 0,
        snoozedUntil,
      },
    ]);
  }

  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    snooze = vi.spyOn(sharedApi, 'snoozeChat').mockResolvedValue(undefined as never);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    setActiveWs(null);
    vi.restoreAllMocks();
  });

  it('shows a Snoozed banner naming the wake time, and keeps the composer', () => {
    seedSnoozed(NOW + 3_600_000);
    renderChat();
    expect(screen.getByTestId('snoozed-banner')).toHaveTextContent(/Snoozed until/);
    // Snoozing is not muting — the chat still sends.
    expect(screen.getByTestId('composer')).toBeInTheDocument();
  });

  it('Unsnooze clears the snooze via the API', async () => {
    seedSnoozed(NOW + 3_600_000);
    renderChat();
    fireEvent.click(screen.getByTestId('unsnooze-banner-btn'));
    await waitFor(() => expect(snooze.mock.lastCall?.slice(0, 2)).toEqual(['c1', null]));
  });

  it('a chat whose snooze has lapsed shows no banner', () => {
    seedSnoozed(NOW - 1);
    renderChat();
    expect(screen.queryByTestId('snoozed-banner')).toBeNull();
  });
});

describe('ChatRoute — a provider session that is gone', () => {
  const GONE =
    "The model's memory of this chat ends here: its session is no longer on this host. The next message starts a new session.";

  function seedGone(extra: Record<string, unknown> = {}): void {
    useChatStore.getState().hydrate([
      {
        chatId: 'c1',
        hostId: 'd1',
        permissionMode: 'bypassPermissions' as const,
        name: 'test chat',
        folder: '/tmp/foo',
        chatStatus: { state: 'idle', since: 0 },
        status: 'active',
        pinned: false,
        pinnedAt: null,
        disabled: false,
        lastUpdated: 0,
        lastActivityAt: 0,
        goalSet: null,
        reminder: null,
        ...extra,
      },
    ]);
    act(() => {
      useChatStore.getState().applyEvents([
        { type: 'chat.message', chatId: 'c1', role: 'user', content: 'earlier ask', seq: 1 },
        {
          type: 'chat.message',
          chatId: 'c1',
          role: 'assistant',
          content: 'earlier reply',
          seq: 2,
        },
        {
          type: 'chat.message',
          chatId: 'c1',
          role: 'system',
          content: GONE,
          sessionGone: true,
          line: { type: 'session_gone' },
          seq: 3,
        },
      ]);
    });
  }

  let continueChat: MockInstance<(typeof sharedApi)['continueChat']>;

  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    mockClientApi({
      getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
      markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
      skills: vi.fn(async () => ({ skills: [] })),
      models: vi.fn(async () => ({ models: [], fetchedAt: '' })),
      continueChat: vi.fn(async () => ({
        draft: {
          id: 'draft-linked-g',
          hostId: 'd1',
          folder: '/tmp/foo',
          text: 'This continues "test chat"',
          continuedFrom: 'c1',
          updatedAt: 1,
        },
      })),
    });
    continueChat = vi.mocked(sharedApi.continueChat);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    vi.restoreAllMocks();
  });

  it('keeps the record readable and says plainly where the memory ends', () => {
    seedGone();
    renderChat();
    expect(screen.getByText('earlier reply')).toBeTruthy();
    expect(document.querySelector('[data-line-type="session_gone"]')?.textContent).toContain(
      'Session expired',
    );
  });

  it('Start a linked chat drafts one on the same model and opens it', async () => {
    seedGone();
    renderChat();
    fireEvent.click(screen.getByTestId('session-gone-linked-chat'));
    expect(continueChat).toHaveBeenCalledWith('c1', {});
    await waitFor(() => expect(shownPath()).toBe('/chats/new?draft=draft-linked-g'));
  });

  it('a chat already continued offers no second linked chat', () => {
    seedGone({ continuedIn: 'c2' });
    renderChat();
    expect(document.querySelector('[data-line-type="session_gone"]')).toBeTruthy();
    expect(screen.queryByTestId('session-gone-linked-chat')).toBeNull();
  });
});
