// spec/14 § Side threads panel — the panel itself: tabs, draft composer,
// sending to a branch, stop, send back, permission cards, branching again
// from inside a tab, and the auto-open reconciler.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { openRef } from '../lib/open.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SideThreadsPanel, SideThreadsReconciler } from '../components/SideThreadsPanel.js';
import { laneOf } from '@patch/outbox';
import {
  useChatStore,
  usePresenceStore,
  outbox,
  DRAFT_TAB_ID,
  type Connection,
} from '@patch/client';
import { useSideThreadsStore } from '../stores/sideThreadsStore.js';
import { openSideThreadDraft, openExistingSideThread } from '../lib/sideThreadActions.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: { getChatHistory: vi.fn().mockResolvedValue({ events: [] }) },
}));

import { api } from '../api/rest.js';

function fakeWs(): { send: ReturnType<typeof vi.fn> } {
  return { send: vi.fn() };
}

function renderPanel(chatId: string, opts: { floating?: boolean } = {}) {
  openRef({ kind: 'chat', chatId });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/jobs']}>
        <SideThreadsReconciler />
        {opts.floating ? <SideThreadsPanel floating /> : <SideThreadsPanel hostChatId={chatId} />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function seedBranches(chatId: string, extra: Array<Record<string, unknown>> = []): void {
  useChatStore.getState().applyEvent({
    type: 'chat.branches',
    chatId,
    activeBranchId: `${chatId}-b0`,
    branches: [
      {
        branchId: `${chatId}-b0`,
        parentBranchId: null,
        forkFromSeq: null,
        label: 'main',
        createdAt: 0,
      },
      ...extra,
    ],
  } as never);
}

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useChatStore.getState()._reset();
  useSideThreadsStore.setState({
    panelChatId: null,
    activeTabByChatId: {},
    closedTabsByChatId: {},
    tabOrderByChatId: {},
    pendingNewTab: {},
    draftByChatId: {},
    poppedOut: false,
  });
  setActiveWs(null);
  usePresenceStore.setState({ connection: 'connected', hasInternet: true });
  vi.mocked(api.getChatHistory).mockResolvedValue({ events: [] });
});
afterEach(() => {
  cleanup();
  for (const e of outbox.list()) outbox.discard(laneOf(e), e.localId);
});

describe('SideThreadsPanel', () => {
  it('renders nothing when the panel is closed', () => {
    seedBranches('c1');
    const { container } = renderPanel('c1');
    expect(container.querySelector('.side-threads-panel')).toBeNull();
  });

  it('a draft (triggered, not yet sent) shows "Off <quote>" and an empty composer', () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'the original message');
    renderPanel('c1');

    expect(screen.getByTestId('side-threads-panel')).toBeTruthy();
    expect(screen.getByTestId('stp-draft').textContent).toContain('the original message');
    expect(screen.getByTestId('stp-draft-composer')).toBeTruthy();
  });

  it('sending from the draft fires chat.side_request with the typed message and no branchId', async () => {
    const ws = fakeWs();
    setActiveWs(ws as unknown as Connection);
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'the original message');
    renderPanel('c1');

    fireEvent.change(screen.getByTestId('stp-draft-composer'), {
      target: { value: 'what did you mean?' },
    });
    fireEvent.click(screen.getByTestId('stp-draft-send'));

    await waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.side_request',
          chatId: 'c1',
          seq: 4,
          message: 'what did you mean?',
        }),
      ),
    );
    const sent = ws.send.mock.calls[0]![0];
    expect(sent.branchId).toBeUndefined();
    // The draft stays up — the panel doesn't jump elsewhere — until the real branch lands.
    expect(useSideThreadsStore.getState().draftByChatId['c1']).toBeDefined();
    expect(screen.getByTestId('stp-draft')).toBeTruthy();
  });

  it('sending from a draft does not flip to another existing thread before the new one lands', () => {
    setActiveWs(fakeWs() as unknown as Connection);
    const existing = {
      branchId: 'c1-b1',
      parentBranchId: 'c1-b0',
      forkFromSeq: 2,
      label: 'side 1',
      createdAt: 1,
      sideThread: true,
    };
    seedBranches('c1', [existing]);
    openSideThreadDraft('c1', 4, 'q');
    renderPanel('c1');
    fireEvent.change(screen.getByTestId('stp-draft-composer'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByTestId('stp-draft-send'));
    expect(screen.queryByTestId('stp-body-c1-b1')).toBeNull();
    expect(screen.getByTestId('stp-draft')).toBeTruthy();

    act(() => {
      seedBranches('c1', [
        existing,
        { ...existing, branchId: 'c1-b2', forkFromSeq: 4, label: 'side 2', createdAt: 2 },
      ]);
    });
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe('c1-b2');
    expect(useSideThreadsStore.getState().draftByChatId['c1']).toBeUndefined();
  });

  it('the reconciler opens the panel on the real branch once chat.branches reports it', async () => {
    setActiveWs(fakeWs() as unknown as Connection);
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'q');
    renderPanel('c1');
    fireEvent.change(screen.getByTestId('stp-draft-composer'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByTestId('stp-draft-send'));

    // The host mints the branch and reports it on chat.branches.
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);

    await waitFor(() => {
      expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe('c1-b1');
    });
    expect(await screen.findByTestId('stp-tab-c1-b1')).toBeTruthy();
  });

  it("does NOT auto-open a chat's PRE-EXISTING side threads just because the panel mounted", () => {
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    const { container } = renderPanel('c1');
    // No pendingNewTab was ever armed, so the panel stays closed even though
    // a side thread already exists.
    expect(container.querySelector('.side-threads-panel')).toBeNull();
  });

  it('tabs show a status dot, switch on click, and support send/stop/send-back', async () => {
    const ws = fakeWs();
    setActiveWs(ws as unknown as Connection);
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
        running: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');

    expect(await screen.findByTestId('stp-body-c1-b1')).toBeTruthy();
    expect(screen.getByTestId('stp-status-dot').className).toContain('running');

    fireEvent.change(screen.getByTestId('stp-composer-c1-b1'), {
      target: { value: 'follow-up' },
    });
    fireEvent.click(screen.getByTestId('stp-send-c1-b1'));
    await waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.input',
          chatId: 'c1',
          branchId: 'c1-b1',
          message: 'follow-up',
        }),
      ),
    );
    // On screen until the thread's own transcript has it.
    expect(screen.getByTestId('stp-unsent').textContent).toContain('follow-up');

    fireEvent.click(screen.getByTestId('stp-stop'));
    await waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith({
        type: 'chat.stop_request',
        chatId: 'c1',
        branchId: 'c1-b1',
      }),
    );

    fireEvent.click(screen.getByTestId('stp-send-back'));
    await waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith({
        type: 'chat.send_back_request',
        chatId: 'c1',
        branchId: 'c1-b1',
      }),
    );
  });

  it('with no link, what is sent stays on screen saying what it waits for', async () => {
    usePresenceStore.setState({ connection: 'reconnecting', hasInternet: false });
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    fireEvent.change(screen.getByTestId('stp-composer-c1-b1'), { target: { value: 'offline' } });
    fireEvent.click(screen.getByTestId('stp-send-c1-b1'));
    const row = await screen.findByTestId('stp-unsent');
    expect(row.textContent).toContain('offline');
    expect(row.textContent).toContain('Sends when you’re back online');

    fireEvent.click(screen.getByTestId('stp-send-back'));
    await waitFor(() => expect(screen.getByTestId('stp-send-back')).toBeDisabled());

    act(() => openSideThreadDraft('c1', 4, 'q'));
    fireEvent.change(screen.getByTestId('stp-draft-composer'), { target: { value: 'why?' } });
    fireEvent.click(screen.getByTestId('stp-draft-send'));
    await waitFor(() => expect(screen.getByTestId('stp-draft-send')).toBeDisabled());
    expect(screen.getByTestId('stp-draft').textContent).toContain('Sends when you’re back online');
    expect(screen.getByTestId('stp-draft-composer')).toHaveValue('why?');
  });

  it('stays at the newest message, leaves a reader who scrolled up alone, and shows what was just sent', async () => {
    const thread = {
      branchId: 'c1-b1',
      parentBranchId: 'c1-b0',
      forkFromSeq: 4,
      label: 'side 1',
      createdAt: 1,
      sideThread: true,
    };
    const say = (...said: string[]): void => {
      vi.mocked(api.getChatHistory).mockResolvedValue({
        events: said.map((content, i) => ({ seq: 10 + i, role: 'assistant', content })),
      });
      act(() => seedBranches('c1', [thread]));
    };
    say('one');
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    await screen.findByText('one');
    // jsdom lays nothing out: a tall transcript in a short panel.
    const stream = screen.getByTestId('stp-stream-c1-b1');
    Object.defineProperty(stream, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 500 });

    say('one', 'two');
    await screen.findByText('two');
    expect(stream.scrollTop).toBe(2000);

    stream.scrollTop = 100;
    fireEvent.scroll(stream);
    say('one', 'two', 'three');
    await screen.findByText('three');
    expect(stream.scrollTop).toBe(100);

    fireEvent.change(screen.getByTestId('stp-composer-c1-b1'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByTestId('stp-send-c1-b1'));
    await screen.findByTestId('stp-unsent');
    expect(stream.scrollTop).toBe(2000);
  });

  it('"Send back to chat" is disabled once sentBack is true', async () => {
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
        sentBack: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    const btn = await screen.findByTestId('stp-send-back');
    expect(btn).toBeDisabled();
    expect(btn.textContent).toBe('Sent back');
  });

  it('closing a tab hides it; the thread (branch) itself is untouched', async () => {
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    expect(await screen.findByTestId('stp-tab-c1-b1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('stp-tab-close-c1-b1'));
    expect(screen.queryByTestId('stp-tab-c1-b1')).toBeNull();
    // The branch is still in the graph — only the UI tab is gone.
    expect(
      useChatStore.getState().branchGraphs['c1']?.branches.some((b) => b.branchId === 'c1-b1'),
    ).toBe(true);
  });

  it("a permission card renders for the branch's own question, and Approve sends + clears it", async () => {
    const ws = fakeWs();
    setActiveWs(ws as unknown as Connection);
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: 'Bash', args: { cmd: 'ls' }, description: 'list files' },
      seq: 1,
      branchId: 'c1-b1',
    });
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');

    expect(await screen.findByTestId('stp-permission-card')).toBeTruthy();
    fireEvent.click(screen.getByTestId('stp-permission-approve'));
    await vi.waitFor(() =>
      expect(ws.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.permission_response',
          chatId: expect.any(String),
          requestId: 'r1',
          approve: true,
        }),
      ),
    );
    expect(useChatStore.getState().sideThreadPermissions['c1::c1-b1']).toHaveLength(0);
  });

  it("a thread still loading says so, never showing the last thread's messages, and a refusal has Retry", async () => {
    const thread = (n: number) => ({
      branchId: `c1-b${n}`,
      parentBranchId: 'c1-b0',
      forkFromSeq: 1,
      label: `t${n}`,
      createdAt: n,
      sideThread: true,
    });
    vi.mocked(api.getChatHistory).mockResolvedValue({
      events: [{ seq: 10, role: 'assistant', content: 'from the first' }],
    });
    seedBranches('c1', [thread(1), thread(2)]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    await screen.findByText('from the first');

    let refuse!: (e: Error) => void;
    vi.mocked(api.getChatHistory).mockReturnValue(new Promise((_, no) => (refuse = no)));
    act(() => openExistingSideThread('c1', 'c1-b2'));
    expect(await screen.findByTestId('load-loading')).toBeTruthy();
    expect(screen.queryByText('from the first')).toBeNull();

    await act(async () => refuse(new Error('500')));
    expect(await screen.findByTestId('load-failed')).toBeTruthy();
    vi.mocked(api.getChatHistory).mockResolvedValue({
      events: [{ seq: 11, role: 'assistant', content: 'from the second' }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('from the second')).toBeTruthy();
  });

  it("shows only the thread's own messages, not the parent messages the track inherits", async () => {
    vi.mocked(api.getChatHistory).mockResolvedValue({
      events: [
        { seq: 2, role: 'user', content: 'inherited user text' },
        { seq: 3, role: 'assistant', content: 'inherited assistant text' },
        { seq: 4, role: 'assistant', content: 'the forked message' },
        { seq: 10, role: 'user', content: 'side question' },
      ],
    });
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');

    await screen.findByText('side question');
    expect(screen.getAllByTestId('stp-msg')).toHaveLength(1);
    expect(screen.queryByText('inherited user text')).toBeNull();
    expect(screen.queryByText('the forked message')).toBeNull();
  });

  it('an answer that lands between polls shows in the open thread, and so does a turn that failed', async () => {
    const thread = {
      branchId: 'c1-b1',
      parentBranchId: 'c1-b0',
      forkFromSeq: 4,
      label: 'side 1',
      createdAt: 1,
      sideThread: true,
    };
    const question = { type: 'chat.message', seq: 10, role: 'user', content: 'side question' };
    const answer = { type: 'chat.message', seq: 11, role: 'assistant', content: 'the answer' };
    const failure = {
      type: 'chat.error',
      seq: 12,
      error: { code: 'folder_missing', message: 'the folder is gone' },
    };
    vi.mocked(api.getChatHistory).mockResolvedValue({ events: [question] });
    seedBranches('c1', [thread]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    await screen.findByText('side question');

    // The turn came and went: the graph is stated again, no longer running.
    vi.mocked(api.getChatHistory).mockResolvedValue({ events: [question, answer] });
    act(() => seedBranches('c1', [thread]));
    await screen.findByText('the answer');

    vi.mocked(api.getChatHistory).mockResolvedValue({ events: [question, answer, failure] });
    act(() => seedBranches('c1', [thread]));
    expect((await screen.findByTestId('turn-error')).textContent).toContain('the folder is gone');
    expect(screen.getAllByTestId('stp-msg')).toHaveLength(2);
  });

  it('branching again from a message inside a tab opens a draft with fromBranchId set to that tab', async () => {
    vi.mocked(api.getChatHistory).mockResolvedValue({
      events: [{ seq: 10, role: 'assistant', content: 'the answer' }],
    });
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');

    const branchAgainBtn = await screen.findByTestId('stp-branch-again-10');
    fireEvent.click(branchAgainBtn);

    expect(useSideThreadsStore.getState().draftByChatId['c1']).toEqual({
      seq: 10,
      quotedMessage: 'the answer',
      fromBranchId: 'c1-b1',
    });
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe(DRAFT_TAB_ID);
  });
});

describe('SideThreadsPanel — alongside tabs', () => {
  it('docked, it belongs to its own chat: a panel hosted by another chat renders nothing', () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'the original message');
    const { unmount } = renderPanel('c1');
    expect(screen.getByTestId('side-threads-panel').getAttribute('data-mode')).toBe('docked');
    unmount();
    renderPanel('c2');
    expect(screen.queryByTestId('side-threads-panel')).toBeNull();
  });

  it('docked, it closes when focus moves to another chat, so it does not reappear on return', () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'the original message');
    renderPanel('c1');
    expect(screen.getByTestId('side-threads-panel')).toBeTruthy();
    act(() => {
      openRef({ kind: 'chat', chatId: 'c2' });
    });
    expect(useSideThreadsStore.getState().panelChatId).toBeNull();
    act(() => {
      openRef({ kind: 'chat', chatId: 'c1' });
    });
    expect(screen.queryByTestId('side-threads-panel')).toBeNull();
  });

  it('popped out, it is a floating window that does not depend on the focused chat', () => {
    seedBranches('c1');
    seedBranches('c2');
    openSideThreadDraft('c1', 4, 'the original message');
    const docked = renderPanel('c1');
    fireEvent.click(screen.getByTestId('stp-pop-toggle'));
    expect(useSideThreadsStore.getState().poppedOut).toBe(true);
    // The docked copy is gone; the floating one shows the same state.
    expect(screen.queryByTestId('side-threads-panel')).toBeNull();
    docked.unmount();
    renderPanel('c2', { floating: true });
    const panel = screen.getByTestId('side-threads-panel');
    expect(panel.getAttribute('data-mode')).toBe('floating');
    expect(screen.getByTestId('stp-draft').textContent).toContain('the original message');
    // Docking it again hands it back to its chat.
    fireEvent.click(screen.getByTestId('stp-pop-toggle'));
    expect(useSideThreadsStore.getState().poppedOut).toBe(false);
    expect(screen.queryByTestId('side-threads-panel')).toBeNull();
  });

  it('a draft tab can be closed like any other tab', () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'the original message');
    const { container } = renderPanel('c1');
    fireEvent.click(screen.getByTestId('stp-tab-close-draft'));
    expect(container.querySelector('.side-threads-panel')).toBeNull();
  });

  const sideBranch = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    branchId: `c1-b${n}`,
    parentBranchId: 'c1-b0',
    forkFromSeq: n,
    label: `side ${n}`,
    createdAt: n,
    sideThread: true,
    ...extra,
  });

  it('the status dot reads needs-you over running over idle', () => {
    seedBranches('c1', [
      sideBranch(1, { running: true }),
      sideBranch(2, { running: true }),
      sideBranch(3),
    ]);
    useChatStore.setState({
      sideThreadPermissions: {
        'c1::c1-b2': [{ requestId: 'r1', tool: 'Bash', description: 'd', args: {} }],
      },
    } as never);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    const dot = (n: number): string =>
      screen.getByTestId(`stp-tab-c1-b${n}`).querySelector('[data-testid="stp-status-dot"]')!
        .className;
    expect(dot(1)).toContain('running');
    expect(dot(2)).toContain('needs-you');
    expect(dot(3)).not.toMatch(/running|needs-you/);
  });

  it('dragging a tab onto another reorders the strip', () => {
    seedBranches('c1', [sideBranch(1), sideBranch(2)]);
    openExistingSideThread('c1', 'c1-b1');
    renderPanel('c1');
    const store: Record<string, string> = {};
    const dataTransfer = {
      types: ['application/x-patch-stp-tab'],
      setData: (k: string, v: string) => void (store[k] = v),
      getData: (k: string) => store[k] ?? '',
    };
    const t1 = screen.getByTestId('stp-tab-c1-b1');
    const t2 = screen.getByTestId('stp-tab-c1-b2');
    fireEvent.dragStart(t2, { dataTransfer });
    fireEvent.drop(t1, { dataTransfer });
    expect(useSideThreadsStore.getState().tabOrderByChatId['c1']).toEqual(['c1-b2', 'c1-b1']);
  });

  it('closing every tab closes the panel', () => {
    seedBranches('c1', [sideBranch(1)]);
    openExistingSideThread('c1', 'c1-b1');
    const { container } = renderPanel('c1');
    fireEvent.click(screen.getByTestId('stp-tab-close-c1-b1'));
    expect(container.querySelector('.side-threads-panel')).toBeNull();
  });
});
