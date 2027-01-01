// spec/15 § Side threads screen — tabs, draft composer, send/stop/send-back,
// permission cards, branching again from inside a tab, and the auto-open
// reconciler. Mirrors web's SideThreadsPanel.test.tsx.

import React from 'react';
import '../src/lib/outbox';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  renderRN,
  renderRNWithNodeMock,
  actSync,
  actAsync,
  flush,
  findHost,
  findAllHost,
  byTestId,
} from './testUtils/render';
import { SideThreadsScreen } from '../src/components/SideThreadsScreen';
import { laneOf } from '@patch/outbox';
import {
  dockEntries,
  outbox,
  useChatStore,
  useDeckStore,
  usePresenceStore,
  DRAFT_TAB_ID,
} from '@patch/client';
import { useSideThreadsStore } from '../src/stores/sideThreadsStore';
import { openSideThreadDraft, openExistingSideThread } from '../src/lib/sideThreadActions';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { __setSafeAreaInsets } from './stubs/safe-area-context';

const wsMock = vi.hoisted(() => ({
  send: vi.fn(),
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
}));
vi.mock('../src/api/ws', () => ({ getWs: () => wsMock }));

const apiMocks = vi.hoisted(() => ({
  getChatHistory: vi.fn(async () => ({ events: [] as unknown[] })),
}));
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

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
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.clearAllMocks();
  useChatStore.getState()._reset();
  for (const e of outbox.list()) outbox.discard(laneOf(e), e.localId);
  usePresenceStore.setState({ connection: 'connected', hasInternet: true });
  useSideThreadsStore.setState({ activeTabByChatId: {}, pendingNewTab: {}, draftByChatId: {} });
  __resetRouterMock();
  apiMocks.getChatHistory.mockResolvedValue({ events: [] });
});

describe('SideThreadsScreen', () => {
  it('shows "No side threads yet" with nothing to show', () => {
    seedBranches('c1');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    expect(findAllHost(r.root, byTestId('side-threads-pane-c1-b1'))).toHaveLength(0);
  });

  it('a draft shows the quote and an empty composer', () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'the original message');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    expect(findAllHost(r.root, byTestId('side-threads-draft-composer'))).toHaveLength(1);
    expect(findHost(r.root, byTestId('side-threads-draft-quote')).children.join('')).toContain(
      'the original message',
    );
  });

  it('sending from the draft fires chat.side_request and keeps the draft up until the branch lands', async () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'q');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    actSync(() =>
      findHost(r.root, byTestId('side-threads-draft-composer')).props.onChangeText(
        'what did you mean?',
      ),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-draft-send')).props.onPress());

    await actAsync(flush);
    await vi.waitFor(() =>
      expect(wsMock.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.side_request',
          chatId: 'c1',
          seq: 4,
          message: 'what did you mean?',
        }),
      ),
    );
    expect(wsMock.send.mock.calls[0]![0].branchId).toBeUndefined();
    // Not replaced by another thread (or the empty state) while the host mints the branch.
    expect(useSideThreadsStore.getState().draftByChatId['c1']).toBeDefined();
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe(DRAFT_TAB_ID);
  });

  it('sending from a draft does not flip to another existing thread before the new one lands', () => {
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    actSync(() =>
      findHost(r.root, byTestId('side-threads-draft-composer')).props.onChangeText('hi'),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-draft-send')).props.onPress());
    expect(findAllHost(r.root, byTestId('side-threads-pane-c1-b1'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('side-threads-draft-quote'))).toHaveLength(1);

    actSync(() => {
      seedBranches('c1', [
        existing,
        { ...existing, branchId: 'c1-b2', forkFromSeq: 4, label: 'side 2', createdAt: 2 },
      ]);
    });
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe('c1-b2');
    expect(useSideThreadsStore.getState().draftByChatId['c1']).toBeUndefined();
  });

  // The root layout pads past the navigation bar once; the screen must not add it again.
  it('does not re-add the system navigation bar inset to the draft composer', () => {
    __setSafeAreaInsets({ bottom: 48 });
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'q');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    const footer = findHost(r.root, byTestId('side-threads-draft-footer'));
    expect(
      (footer.props.style as { padding: number; paddingBottom?: number }).paddingBottom,
    ).toBeUndefined();
    __setSafeAreaInsets({ bottom: 10 });
  });

  it("does not re-add the system navigation bar inset to a thread's composer", async () => {
    __setSafeAreaInsets({ bottom: 48 });
    seedBranches('c1', [
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 2,
        label: 'side 1',
        createdAt: 1,
        sideThread: true,
      },
    ]);
    openExistingSideThread('c1', 'c1-b1');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);
    const footer = findHost(r.root, byTestId('side-threads-footer-c1-b1'));
    expect((footer.props.style as { paddingBottom?: number }).paddingBottom).toBeUndefined();
    __setSafeAreaInsets({ bottom: 10 });
  });

  it('the reconciler opens the tab on the real branch once chat.branches reports it', () => {
    seedBranches('c1');
    openSideThreadDraft('c1', 4, 'q');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    actSync(() =>
      findHost(r.root, byTestId('side-threads-draft-composer')).props.onChangeText('hi'),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-draft-send')).props.onPress());

    actSync(() => {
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
    });

    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe('c1-b1');
  });

  it("does NOT auto-open a chat's PRE-EXISTING side threads just because the screen mounted", () => {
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    // No tab is forced active (no pendingNewTab armed) — the screen falls
    // back to the last/only one via its own resolvedActive logic, but the
    // STORE itself records no auto-open.
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBeUndefined();
    void r;
  });

  it('a tab shows the status dot; send/stop/send-back all address the right branch', async () => {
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);

    expect(findAllHost(r.root, byTestId('side-threads-pane-c1-b1'))).toHaveLength(1);

    actSync(() =>
      findHost(r.root, byTestId('side-threads-composer-c1-b1')).props.onChangeText('follow-up'),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-send-c1-b1')).props.onPress());
    await actAsync(flush);
    await vi.waitFor(() =>
      expect(wsMock.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.input',
          chatId: 'c1',
          branchId: 'c1-b1',
          message: 'follow-up',
        }),
      ),
    );
    // On screen until the thread's own transcript has it.
    expect(findAllHost(r.root, byTestId('side-threads-unsent'))).toHaveLength(1);

    actSync(() => findHost(r.root, byTestId('side-threads-stop')).props.onPress());
    await vi.waitFor(() =>
      expect(wsMock.send).toHaveBeenCalledWith({
        type: 'chat.stop_request',
        chatId: 'c1',
        branchId: 'c1-b1',
      }),
    );

    actSync(() => findHost(r.root, byTestId('side-threads-send-back')).props.onPress());
    await actAsync(flush);
    await vi.waitFor(() =>
      expect(wsMock.send).toHaveBeenCalledWith({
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);
    const lines = (): string[] =>
      findAllHost(r.root, byTestId('delivery-pending')).map((n) => n.children.join(''));

    actSync(() =>
      findHost(r.root, byTestId('side-threads-composer-c1-b1')).props.onChangeText('offline'),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-send-c1-b1')).props.onPress());
    await actAsync(flush);
    expect(findAllHost(r.root, byTestId('side-threads-unsent'))).toHaveLength(1);
    expect(lines()).toEqual(['Sends when you’re back online']);

    actSync(() => findHost(r.root, byTestId('side-threads-send-back')).props.onPress());
    await actAsync(flush);
    expect(findHost(r.root, byTestId('side-threads-send-back')).props.disabled).toBe(true);

    actSync(() => openSideThreadDraft('c1', 4, 'q'));
    actSync(() =>
      findHost(r.root, byTestId('side-threads-draft-composer')).props.onChangeText('why?'),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-draft-send')).props.onPress());
    await actAsync(flush);
    expect(lines()).toEqual(['Sends when you’re back online']);
    expect(findHost(r.root, byTestId('side-threads-draft-send')).props.disabled).toBe(true);
    expect(wsMock.send).not.toHaveBeenCalled();
  });

  it('stays at the newest message, leaves a reader who scrolled up alone, and shows what was just sent', async () => {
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
    const scrollToEnd = vi.fn();
    const r = renderRNWithNodeMock(<SideThreadsScreen chatId="c1" />, () => ({ scrollToEnd }));
    await actAsync(flush);
    const transcript = () => findHost(r.root, byTestId('side-threads-transcript')).props;

    scrollToEnd.mockClear();
    transcript().onContentSizeChange();
    expect(scrollToEnd).toHaveBeenCalled();

    transcript().onScrollBeginDrag();
    transcript().onScrollEndDrag({
      nativeEvent: {
        contentOffset: { y: 0 },
        layoutMeasurement: { height: 500 },
        contentSize: { height: 2000 },
      },
    });
    await actAsync(flush);
    scrollToEnd.mockClear();
    transcript().onContentSizeChange();
    expect(scrollToEnd).not.toHaveBeenCalled();

    actSync(() =>
      findHost(r.root, byTestId('side-threads-composer-c1-b1')).props.onChangeText('offline'),
    );
    actSync(() => findHost(r.root, byTestId('side-threads-send-c1-b1')).props.onPress());
    await actAsync(flush);
    expect(scrollToEnd).toHaveBeenCalled();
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);
    const btn = findHost(r.root, byTestId('side-threads-send-back'));
    expect(btn.props.disabled).toBe(true);
  });

  it("a request of the branch's own is in the thread's dock; Deny sends the words typed as its reason", async () => {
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
    useDeckStore.getState().arrived('c1::c1-b1', 'r1', dockEntries('c1', 'c1-b1'), false);
    openExistingSideThread('c1', 'c1-b1');
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);
    now += 1_000;

    expect(findAllHost(r.root, byTestId('request-card'))).toHaveLength(1);
    const field = findHost(r.root, byTestId('side-threads-composer-c1-b1'));
    expect(field.props.placeholder).toBe('Deny with a reason');
    actSync(() => field.props.onChangeText('not that'));
    actSync(() => findHost(r.root, byTestId('request-deny')).props.onPress());
    await vi.waitFor(() =>
      expect(wsMock.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'chat.permission_response',
          chatId: 'c1',
          requestId: 'r1',
          approve: false,
          reason: 'not that',
        }),
      ),
    );
  });

  it("shows only the thread's own messages, not the parent messages the track inherits", async () => {
    apiMocks.getChatHistory.mockResolvedValue({
      events: [
        { seq: 2, role: 'user', content: 'inherited user text' },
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);

    expect(findHost(r.root, byTestId('side-threads-msg-10'))).toBeTruthy();
    expect(() => findHost(r.root, byTestId('side-threads-msg-2'))).toThrow();
    expect(() => findHost(r.root, byTestId('side-threads-msg-4'))).toThrow();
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
    apiMocks.getChatHistory.mockResolvedValue({ events: [question] });
    seedBranches('c1', [thread]);
    openExistingSideThread('c1', 'c1-b1');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);
    expect(findAllHost(r.root, byTestId('side-threads-msg-11'))).toHaveLength(0);

    // The turn came and went: the graph is stated again, no longer running.
    apiMocks.getChatHistory.mockResolvedValue({ events: [question, answer] });
    actSync(() => seedBranches('c1', [thread]));
    await actAsync(flush);
    expect(findAllHost(r.root, byTestId('side-threads-msg-11'))).toHaveLength(1);

    apiMocks.getChatHistory.mockResolvedValue({ events: [question, answer, failure] });
    actSync(() => seedBranches('c1', [thread]));
    await actAsync(flush);
    expect(findAllHost(r.root, byTestId('turn-error'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('side-threads-msg-12'))).toHaveLength(0);
  });

  it('long-pressing a message inside a tab opens a draft with fromBranchId set to that tab', async () => {
    apiMocks.getChatHistory.mockResolvedValue({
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
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    await actAsync(flush);

    actSync(() => findHost(r.root, byTestId('side-threads-msg-10')).props.onLongPress());

    expect(useSideThreadsStore.getState().draftByChatId['c1']).toEqual({
      seq: 10,
      quotedMessage: 'the answer',
      fromBranchId: 'c1-b1',
    });
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe(DRAFT_TAB_ID);
  });

  it('Back goes to the main chat', () => {
    seedBranches('c1');
    const r = renderRN(<SideThreadsScreen chatId="c1" />);
    actSync(() => findHost(r.root, byTestId('side-threads-back')).props.onPress());
    expect(routerMock.back).toHaveBeenCalled();
  });
});
