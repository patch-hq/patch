import { api as sharedApi } from '@patch/client';
// Putting a chat away (archive, snooze, delete), from whichever control did
// it: the tab you are on moves to the next chat, the others showing it close.

import { useListViewStore } from '@patch/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useLeaveWhenArchivedElsewhere } from '../lib/leaveChats.js';
import { QuietBar } from './helpers/QuietBar.js';
import { Sidebar } from '../components/Sidebar.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { SnoozeSheet } from '../components/SnoozeSheet.js';
import { type JSX } from 'react';
import { type ChatRow, useChatStore, usePresenceStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useSelectionStore } from '../stores/selectionStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusedChatId } from '../model/select.js';
import { chat, view, group, groupRefs, layout, single, split, ws } from './layoutFixtures.js';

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
    readSeq: 0,
    lastSeq: 0,
    preview: null,
    goal: null,
    goalProgress: null,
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
  groupRefs().flatMap((refs) =>
    refs.map((r) =>
      r.kind === 'chat' ? r.chatId : r.kind === 'view' ? `view:${r.viewId}` : r.kind,
    ),
  );

/** r1, r2 and r3 each in a group of their own, r2 focused. */
const three = () =>
  layout(
    split('s', 'row', group('g1'), group('g2'), group('g3')),
    'g2',
    ws('g1', [chat('r1')]),
    ws('g2', [chat('r2')]),
    ws('g3', [chat('r3')]),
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
    store().load(three());
    useChatStore.getState()._reset();
    useChatStore.getState().show('r1');
    useChatStore.getState().show('r2');
    useChatStore.getState().show('r3');
    useChatStore.getState().show('gone');
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useListViewStore.setState({ filter: 'all', owed: {} });
    useUiStore.setState({ errors: [], snoozeSheet: null });
    useUiStore.getState().setSearchQuery('');
    useSelectionStore.setState({ order: [], anchor: null, selected: [] });
    vi.spyOn(sharedApi, 'snoozeChat').mockResolvedValue(undefined as never);
    vi.spyOn(sharedApi, 'archiveChat').mockResolvedValue({ ok: true });
    seedThree();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('the bar archive icon closes the chat and focuses the next one', () => {
    mount(<QuietBar row={row({ chatId: 'r2', lastUpdated: 200 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r1', 'r3']);
    expect(focusedChatId(store())).toBe('r3');
  });

  it('swaps the group to the next chat when it is not already shown, and Back skips the archived one', () => {
    store().load(
      layout(
        split('s', 'row', group('g1'), group('g2')),
        'g2',
        ws('g1', [chat('r1')]),
        ws('g2', [chat('r2')]),
      ),
    );
    mount(<QuietBar row={row({ chatId: 'r2', lastUpdated: 200 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r1', 'r3']);
    expect(focusedChatId(store())).toBe('r3');
    expect(store().history.entries.map((e) => e.ref)).not.toContainEqual(chat('r2'));
  });

  it('a chat that is not the one shown closes without moving the focused tab', () => {
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('archive-btn-r3'));
    expect(open()).toEqual(['r1', 'r2']);
    expect(focusedChatId(store())).toBe('r2');
  });

  it("closes the chat's tool and file tabs with it, and no other chat's", () => {
    store().load(
      layout(
        split('s', 'row', group('g1'), group('g2')),
        'g1',
        ws('g1', [chat('r1'), view('r1', 'a.ts')]),
        ws('g2', [chat('r2'), view('r2', 'b.ts')]),
      ),
    );
    mount(<QuietBar row={row({ chatId: 'r1', lastUpdated: 300 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r2', 'view:b.ts']);
  });

  it('archiving the only chat opens the new-chat screen', () => {
    store().load(single([chat('r1')]));
    useChatStore.getState().hydrate([row({ chatId: 'r1', lastUpdated: 300 })]);
    mount(<QuietBar row={row({ chatId: 'r1', lastUpdated: 300 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['newChat']);
  });

  it('archiving one side of a split leaves the other, instead of opening the next chat', () => {
    store().load(single([chat('r1'), chat('r3')]));
    store().splitTab('w1-t1', 'right');
    store().setActive('g1', 'w1-t0');
    mount(<QuietBar row={row({ chatId: 'r1', lastUpdated: 300 })} />);
    fireEvent.click(screen.getByTestId('action-archive'));
    expect(open()).toEqual(['r3']);
    expect(focusedChatId(store())).toBe('r3');
  });

  it('unarchiving stays put', () => {
    useChatStore
      .getState()
      .hydrate([row({ chatId: 'r1', status: 'archived' }), row({ chatId: 'r2' })]);
    mount(<QuietBar row={row({ chatId: 'r1', status: 'archived' })} />);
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
    store().load(single([chat('r1')]));
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('archive-btn-r3'));
    expect(open()).toEqual(['r1']);
  });

  it('a bulk archive closes every chat it archives', async () => {
    mount(<Sidebar />);
    fireEvent.click(screen.getByTestId('chat-row-r1'), { button: 0 });
    fireEvent.click(screen.getByTestId('chat-row-r2'), { shiftKey: true, button: 0 });
    fireEvent.click(screen.getByTestId('selection-archive'));
    fireEvent.click(await screen.findByTestId('confirm-ok'));
    await vi.waitFor(() => expect(open()).toEqual(['r3']));
  });

  it('snoozing the open chat moves on like archiving', () => {
    mount(<QuietBar row={row({ chatId: 'r2', lastUpdated: 200 })} />);
    fireEvent.click(screen.getByTestId('action-more'));
    fireEvent.click(screen.getByTestId('head-menu-snooze'));
    fireEvent.click(screen.getByTestId('snooze-sheet-preset-1-hour'));
    expect(open()).toEqual(['r1', 'r3']);
    expect(focusedChatId(store())).toBe('r3');
  });

  it('snoozing the only chat leaves you on a new chat', () => {
    store().load(single([chat('r1')]));
    useChatStore.getState().hydrate([row({ chatId: 'r1' })]);
    mount(<QuietBar row={row({ chatId: 'r1' })} />);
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
      store().load(single([chat('r2')]));
      mount(<Shell />);
      act(() => archivedElsewhere('r1'));
      expect(open()).toEqual(['r2']);
    });

    it('an archived chat opened from its URL stays open when its row arrives', () => {
      store().load(single([chat('gone')]));
      mount(<Shell />);
      act(() => useChatStore.getState().mergeChats([row({ chatId: 'gone', status: 'archived' })]));
      expect(open()).toEqual(['gone']);
    });

    it('an archive made here and then echoed by the host closes it once and changes nothing more', () => {
      mount(
        <>
          <Shell />
          <QuietBar row={row({ chatId: 'r2', lastUpdated: 200 })} />
        </>,
      );
      fireEvent.click(screen.getByTestId('action-archive'));
      expect(open()).toEqual(['r1', 'r3']);
      act(() => archivedElsewhere('r2'));
      expect(open()).toEqual(['r1', 'r3']);
    });
  });
});
