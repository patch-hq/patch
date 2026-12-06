// spec/14 § Composer — opening a chat puts the cursor in the composer, so
// typing is what you do next without clicking the field first.
//
// The mechanism is `<Composer autoFocus key={chatId}>` on ChatRoute: the key
// remounts the composer on every client-side navigation into a chat (sidebar
// click, keyboard switch, the auto-advance after archiving), so the mount-time
// focus fires each time rather than only once per session. These lock both
// halves — that the prop is passed at all, and that the remount re-fires it —
// plus the guard that stops it stealing the cursor from a card that has
// already taken it for its own keys.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import { ChatRoute } from '../routes/ChatRoute.js';
import { useChatStore, type ChatEventEntry } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { setActiveWs } from '../api/ws.js';
import { useComposerDraftStore } from '../stores/composerDraftStore.js';
import { useViewPositionStore } from '../stores/viewPositionStore.js';
import { quoteSelectionIntoComposer } from '../lib/quoteSelection.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
  },
}));

function row(chatId: string) {
  return {
    chatId,
    hostId: 'd1',
    permissionMode: 'auto' as const,
    name: chatId,
    folder: 'foo',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active' as const,
    pinned: false,
    pinnedAt: null,
    disabled: false,
    lastUpdated: 0,
  };
}

// One `hydrate()` call for every chat a test needs — it REPLACES the map.
function seed(chatIds: string[], timelines: Record<string, ChatEventEntry[]> = {}): void {
  useChatStore.getState().hydrate(chatIds.map(row));
  useChatStore.setState((s) => ({ timelines: { ...s.timelines, ...timelines } }));
}

// A "go to that chat" control rendered beside the route, so a chat switch runs
// through the real router the way a sidebar click does.
function GoTo({ to }: { to: string }): JSX.Element {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="go-to" onClick={() => navigate(`/chats/${to}`)}>
      go
    </button>
  );
}

function GoToBoth(): JSX.Element {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" data-testid="go-a" onClick={() => navigate('/chats/c-a')} />
      <button type="button" data-testid="go-b" onClick={() => navigate('/chats/c-b')} />
    </>
  );
}

function renderAt(chatId: string, switchTo?: string) {
  const ws = {
    send() {},
    requestHistory() {},
  } as unknown as Parameters<typeof ChatRoute>[0]['ws'];
  return render(
    <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
      {switchTo ? <GoTo to={switchTo} /> : null}
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={ws} />} />
      </Routes>
    </MemoryRouter>,
  );
}

function composer(): HTMLElement {
  return screen.getByTestId('composer-input');
}

describe('ChatRoute — composer focus on chat open', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    useUiStore.setState({ pendingDiffByChat: {} });
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => cleanup());

  it('puts the cursor in the composer when a chat is opened directly', () => {
    seed(['c-a']);
    renderAt('c-a');
    expect(document.activeElement).toBe(composer());
  });

  // The regression this guards: without `autoFocus` on ChatRoute's Composer the
  // above passes nowhere, and without `key={chatId}` the composer is reused
  // across the switch and the mount effect never runs a second time.
  it('re-focuses the composer on a switch to another chat', () => {
    seed(['c-a', 'c-b']);
    renderAt('c-a', 'c-b');
    const first = composer();
    expect(document.activeElement).toBe(first);

    // Move the cursor off the composer, then navigate the way a sidebar row
    // click does.
    const elsewhere = document.createElement('button');
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    act(() => {
      screen.getByTestId('go-to').click();
    });

    const second = composer();
    expect(second).not.toBe(first);
    expect(document.activeElement).toBe(second);
    elsewhere.remove();
  });

  // A pending approval card focuses itself on mount so its documented 1/2/3
  // chords work immediately. Its effect runs before the composer's (it is
  // earlier in the tree), and the composer must leave that claim alone.
  it('leaves the cursor on a pending permission card', () => {
    const permission: ChatEventEntry = {
      seq: 1,
      kind: 'permission',
      tool: 'Write',
      requestId: 'req-1',
      at: 0,
    };
    seed(['c-perm'], { 'c-perm': [permission] });
    renderAt('c-perm');

    expect(document.activeElement).toBe(screen.getByTestId('permission'));
    expect(document.activeElement).not.toBe(composer());
  });

  it('takes nothing while the connection is down', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    seed(['c-a']);
    renderAt('c-a');
    expect(document.activeElement).not.toBe(composer());
  });

  // A touch device has no cursor to save and focusing raises the soft
  // keyboard over the transcript the user opened the chat to read.
  it('leaves the field unfocused on a touch device', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q === '(pointer: coarse)',
    })) as unknown as typeof window.matchMedia;
    try {
      seed(['c-a']);
      renderAt('c-a');
      expect(document.activeElement).not.toBe(composer());
    } finally {
      window.matchMedia = original;
    }
  });

  // Characterization: what belongs to a chat stays with it across A -> B -> A.
  describe('switching chats A -> B -> A', () => {
    const msg = (seq: number, extra: Partial<ChatEventEntry> = {}): ChatEventEntry =>
      ({
        seq,
        kind: 'message',
        role: seq % 2 === 0 ? 'user' : 'assistant',
        content: extra.content ?? `message ${seq}`,
        at: seq,
        ...extra,
      }) as ChatEventEntry;

    function renderAB() {
      const ws = { send() {}, requestHistory() {} } as unknown as Parameters<
        typeof ChatRoute
      >[0]['ws'];
      return render(
        <MemoryRouter initialEntries={['/chats/c-a']}>
          <GoToBoth />
          <Routes>
            <Route path="/chats/:chatId" element={<ChatRoute ws={ws} />} />
          </Routes>
        </MemoryRouter>,
      );
    }
    const go = (id: 'go-a' | 'go-b') =>
      act(() => {
        screen.getByTestId(id).click();
      });

    beforeEach(() => {
      window.localStorage.clear();
      useComposerDraftStore.getState()._reset();
      useViewPositionStore.setState({ scroll: null });
    });

    it("restores A's draft and quote on return, and leaks none of A's state into B", () => {
      seed(['c-a', 'c-b'], {
        'c-a': [msg(2), msg(3)],
        'c-b': [msg(1, { content: 'b one' }), msg(2, { content: 'b two' })],
      });
      renderAB();

      act(() => quoteSelectionIntoComposer('c-a', 'quoted from A'));
      const draftA = useComposerDraftStore.getState().get('c-a');
      expect(draftA).toContain('quoted from A');
      // The server's echo of the write is what a mounted composer picks up (applied on blur).
      fireEvent.blur(composer());
      act(() => useComposerDraftStore.getState().applyDraftUpdated('c-a', draftA, Date.now()));
      // A message context menu is open in A.
      fireEvent.contextMenu(screen.getAllByTestId('msg')[0]!);
      expect(screen.getByTestId('msg-context-menu')).toBeInTheDocument();

      go('go-b');
      expect(composer()).toHaveValue('');
      expect(useComposerDraftStore.getState().get('c-b')).toBe('');
      expect(screen.queryByTestId('msg-context-menu')).toBeNull();
      expect(document.body.textContent).not.toContain('quoted from A');
      expect(screen.getAllByTestId('msg')).toHaveLength(2);

      go('go-a');
      expect(useComposerDraftStore.getState().get('c-a')).toBe(draftA);
      expect(screen.queryByTestId('msg-context-menu')).toBeNull();
      expect(screen.getAllByTestId('msg')).toHaveLength(2);
    });

    it('a turn edit open in A does not show its banner in B', () => {
      seed(['c-a', 'c-b'], {
        'c-a': [msg(2), msg(3)],
        'c-b': [msg(1, { content: 'b one' }), msg(2, { content: 'b two' })],
      });
      renderAB();
      fireEvent.click(screen.getAllByTestId('msg-edit')[0]!);
      expect(screen.getByTestId('composer-edit-banner')).toBeInTheDocument();
      go('go-b');
      expect(screen.queryByTestId('composer-edit-banner')).toBeNull();
    });

    // KNOWN BUG (found by this characterization): the banner clears but the
    // edited text of A's turn is still handed to B's composer. Flip to it()
    // when the edit state is owned per chat.
    it.fails("KNOWN BUG: a turn edit open in A puts its text in B's composer", () => {
      seed(['c-a', 'c-b'], {
        'c-a': [msg(2), msg(3)],
        'c-b': [msg(1, { content: 'b one' }), msg(2, { content: 'b two' })],
      });
      renderAB();
      fireEvent.click(screen.getAllByTestId('msg-edit')[0]!);
      go('go-b');
      expect(composer()).toHaveValue('');
    });

    // KNOWN BUG (found by this characterization): the route's "queued message
    // left the queue" effect runs on the timeline change of the switch, before
    // the chatId reset clears the open queued edit, so A's edit text lands in
    // B's composer. Flip to it() when the edit state is owned per chat.
    it.fails("KNOWN BUG: a queued edit open in A drops its text into B's composer", () => {
      seed(['c-a', 'c-b'], {
        'c-a': [msg(2), msg(3, { queued: true, localId: 'Q1', role: 'user' })],
        'c-b': [msg(1, { content: 'b one' }), msg(2, { content: 'b two' })],
      });
      renderAB();
      fireEvent.click(screen.getAllByTestId('msg-content').at(-1)!);
      expect(screen.getByTestId('msg-edit-input')).toBeInTheDocument();
      go('go-b');
      expect(composer()).toHaveValue('');
    });

    it('reports the open chat as the scroll owner, never the chat just left', () => {
      seed(['c-a', 'c-b'], {
        'c-a': Array.from({ length: 5 }, (_, i) => msg(i)),
        'c-b': Array.from({ length: 5 }, (_, i) => msg(i)),
      });
      renderAB();
      let top = 10;
      // The first scroll after an open can be our own pin; each one moves the stream.
      const scrollStream = () => {
        const stream = screen.getByTestId('chat-stream');
        top += 10;
        stream.scrollTop = top;
        fireEvent.scroll(stream);
      };
      scrollStream();
      expect(useViewPositionStore.getState().scroll?.chatId).toBe('c-a');
      go('go-b');
      scrollStream();
      expect(useViewPositionStore.getState().scroll?.chatId).toBe('c-b');
      go('go-a');
      scrollStream();
      expect(useViewPositionStore.getState().scroll?.chatId).toBe('c-a');
    });
  });
});
