// Putting a chat away (archive, snooze, delete), from whichever control did
// it: the tab you are on moves to the next chat, the others showing it close.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useLeaveWhenArchivedElsewhere } from '../lib/leaveChats.js';
import { ChatBar } from '../components/ChatBar.js';
import { Sidebar } from '../components/Sidebar.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { SnoozeSheet } from '../components/SnoozeSheet.js';
import { type JSX } from 'react';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusedChatId, focusedTab } from '../model/select.js';
import { current } from '../model/tab.js';
import { groupsOf } from '../model/tree.js';
import { api } from '../api/rest.js';
import type { ChatRow } from '../stores/types.js';
import { chat, file, group, layout } from './layoutFixtures.js';

vi.mock('../lib/voiceController.js', () => ({
  startVoiceCall: vi.fn(async () => {}),
  startVoiceNote: vi.fn(async () => {}),
  sendVoiceNote: vi.fn(),
  promoteNoteToToggle: vi.fn(),
}));

function row(overrides: Partial<ChatRow> = {}): ChatRow {
  return {
    chatId: 'r1',
    hostId: 'd1',
    permissionMode: 'bypassPermissions',
    name: 'a chat',
    folder: '~/proj',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
    lastReadSeq: 0,
    lastSeq: 0,
    preview: null,
    goal: null,
    goalProgress: null,
    lastGoal: null,
    reminder: null,
    statusSummary: null,
    statusKind: null,
    statusDeclared: null,
    pendingPermissions: [],
    pendingWake: null,
    todos: [],
    snoozedUntil: null,
    ...overrides,
  } as ChatRow;
}

/** Three rows in one folder, drawn newest-first: r1, r2, r3. */
function seedThree(): void {
  useChatStore
    .getState()
    .hydrate([
      row({ chatId: 'r1', lastUpdated: 300 }),
      row({ chatId: 'r2', lastUpdated: 200 }),
      row({ chatId: 'r3', lastUpdated: 100 }),
    ]);
}

const store = () => useLayoutStore.getState();

/** What is open, as `chatId` or `kind:path`, in reading order. */
const open = (): string[] =>
  groupsOf(store().root).flatMap((g) =>
    g.tabs.map((t) => {
      const r = t.entries[t.at]!;
      return r.kind === 'chat' ? r.chatId : r.kind === 'file' ? `file:${r.path}` : r.kind;
    }),
  );

function mount(...ui: JSX.Element[]): void {
  render(
    <MemoryRouter>
      {ui}
      <ConfirmModal />
      <SnoozeSheet />
    </MemoryRouter>,
  );
}

describe('putting the open chat away moves on', () => {
  beforeEach(() => {
    store().load(layout(group('g1', [chat('r1'), chat('r2'), chat('r3')], 1), 'g1'));
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useUiStore.getState().setArchivedOpen(false);
    useUiStore.getState().setDeletedOpen(false);
    useUiStore.getState().setAttentionOnly(false);
    useUiStore.setState({ forgottenFolders: [], errors: [], snoozeSheet: null });
    useUiStore.getState().setSearchQuery('');
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
    vi.spyOn(api, 'snoozeChat').mockResolvedValue(undefined as never);
    vi.spyOn(api, 'archiveChat').mockResolvedValue(undefined as never);
    vi.spyOn(api, 'listChatsArchived').mockResolvedValue({ chats: [], nextCursor: null });
    vi.spyOn(api, 'listChatsDeleted').mockResolvedValue({ chats: [], nextCursor: null });
    seedThree();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('the bar archive icon closes the chat and focuses the next one', () => {
    mount(<ChatBar row={row({ chatId: 'r2', lastUpdated: 200 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r1', 'r3']);
    expect(focusedChatId(store())).toBe('r3');
    expect(useChatStore.getState().chats['r2']?.status).toBe('archived');
  });

  it('opens the next chat in the same tab when it is not already open, and Back skips the archived one', () => {
    store().load(layout(group('g1', [chat('r1'), chat('r2')], 1), 'g1'));
    mount(<ChatBar row={row({ chatId: 'r2', lastUpdated: 200 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r1', 'r3']);
    const tab = focusedTab(store())!;
    expect(tab.entries.map((e) => (e.kind === 'chat' ? e.chatId : e.kind))).toEqual(['r3']);
    expect(current(tab)).toEqual(chat('r3'));
  });

  it('a chat that is not the one shown closes without moving the focused tab', () => {
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('archive-btn-r3'));
    expect(open()).toEqual(['r1', 'r2']);
    expect(focusedChatId(store())).toBe('r2');
  });

  it("closes the chat's tool and file tabs with it, and no other chat's", () => {
    store().load(
      layout(group('g1', [chat('r1'), file('r1', 'a.ts'), chat('r2'), file('r2', 'b.ts')]), 'g1'),
    );
    mount(<ChatBar row={row({ chatId: 'r1', lastUpdated: 300 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r2', 'file:b.ts']);
  });

  it('archiving the only chat opens the new-chat screen', () => {
    useChatStore.getState().hydrate([row({ chatId: 'r1', lastUpdated: 300 })]);
    store().load(layout(group('g1', [chat('r1')]), 'g1'));
    mount(<ChatBar row={row({ chatId: 'r1', lastUpdated: 300 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['newChat']);
  });

  it('unarchiving stays put', () => {
    useChatStore
      .getState()
      .hydrate([row({ chatId: 'r1', status: 'archived' }), row({ chatId: 'r2' })]);
    mount(<ChatBar row={row({ chatId: 'r1', status: 'archived' })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r1', 'r2', 'r3']);
  });

  it('the sidebar row archive button closes the chat when it is open', () => {
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('archive-btn-r1'));
    expect(open()).toEqual(['r2', 'r3']);
    expect(focusedChatId(store())).toBe('r2');
  });

  it('archiving a chat that is not open leaves what is open alone', () => {
    store().load(layout(group('g1', [chat('r1')]), 'g1'));
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('archive-btn-r3'));
    expect(open()).toEqual(['r1']);
    expect(useChatStore.getState().chats['r3']?.status).toBe('archived');
  });

  it('a bulk archive closes every chat it archives', async () => {
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('chat-row-r1'), { button: 0 });
    fireEvent.click(screen.getByTestId('chat-row-r2'), { shiftKey: true, button: 0 });
    fireEvent.click(screen.getByTestId('selection-archive'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await vi.waitFor(() => expect(open()).toEqual(['r3']));
    expect(useChatStore.getState().chats['r2']?.status).toBe('archived');
  });

  it('snoozing the open chat moves on like archiving', () => {
    mount(<ChatBar row={row({ chatId: 'r2', lastUpdated: 200 })} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-snooze'));
    fireEvent.click(screen.getByTestId('snooze-sheet-preset-1-hour'));
    expect(open()).toEqual(['r1', 'r3']);
    expect(focusedChatId(store())).toBe('r3');
    expect(useChatStore.getState().chats['r2']?.snoozedUntil).not.toBeNull();
  });

  it('snoozing the only chat leaves you on a new chat', () => {
    useChatStore.getState().hydrate([row({ chatId: 'r1' })]);
    store().load(layout(group('g1', [chat('r1')]), 'g1'));
    mount(<ChatBar row={row({ chatId: 'r1' })} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-snooze'));
    fireEvent.click(screen.getByTestId('snooze-sheet-preset-1-hour'));
    expect(open()).toEqual(['newChat']);
  });

  describe('archived from another surface', () => {
    function Shell(): null {
      useLeaveWhenArchivedElsewhere();
      return null;
    }
    const archivedElsewhere = (chatId: string): void =>
      useChatStore.getState().applyEvent({
        type: 'chat.state',
        chatId,
        chatStatus: { state: 'idle', since: 0 },
        permissionMode: 'bypassPermissions',
        status: 'archived',
        lastUpdated: 200,
      });

    it('the open chat closes and the tab moves on', () => {
      mount(<Shell />);
      act(() => archivedElsewhere('r2'));
      expect(open()).toEqual(['r1', 'r3']);
      expect(focusedChatId(store())).not.toBe('r2');
    });

    it('a chat that is not open changes nothing', () => {
      store().load(layout(group('g1', [chat('r2')]), 'g1'));
      mount(<Shell />);
      act(() => archivedElsewhere('r1'));
      expect(open()).toEqual(['r2']);
    });

    it('an archived chat opened from its URL stays open when its row arrives', () => {
      store().load(layout(group('g1', [chat('gone')]), 'g1'));
      mount(<Shell />);
      act(() => useChatStore.getState().mergeChats([row({ chatId: 'gone', status: 'archived' })]));
      expect(open()).toEqual(['gone']);
    });

    it('an archive made here and then echoed by the host closes it once and changes nothing more', () => {
      mount(
        <>
          <Shell />
          <ChatBar row={row({ chatId: 'r2', lastUpdated: 200 })} />
        </>,
      );
      fireEvent.click(screen.getByTestId('action-archive'));
      expect(open()).toEqual(['r1', 'r3']);
      act(() => archivedElsewhere('r2'));
      expect(open()).toEqual(['r1', 'r3']);
    });
  });
});
