// spec/04 ## Message queueing § Edit — "click to edit a queued message". A
// message queued behind a running turn can be clicked and edited before it is
// delivered: the same in-place editor a settled turn's edit uses, saving fires
// `chat.edit_queued_request`, the host's `chat.queued` re-announce updates the
// entry IN PLACE (never reorders the queue), the auto-interrupt countdown is
// held while the editor is open, and a message that starts running mid-edit
// closes the editor, says so, and puts the edited text in the composer.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { type ChatEventEntry, useChatStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { setActiveWs } from '../api/ws.js';
import { toastText } from './helpers/errorTitle.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    checkHooks: vi.fn(async () => ({ decision: 'pass', results: [] })),
  },
}));

type Ws = Parameters<typeof ChatRoute>[0]['ws'];

function seed(chatId: string, timeline: ChatEventEntry[], running = true): void {
  useChatStore.getState().hydrate([
    {
      chatId,
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: chatId,
      folder: 'foo',
      chatStatus: { state: running ? 'running' : 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      lastActivityAt: 0,
    },
  ]);
  useChatStore.setState((s) => ({ timelines: { ...s.timelines, [chatId]: timeline } }));
}

const queued = (localId: string, content: string, seq: number): ChatEventEntry => ({
  seq,
  kind: 'message',
  role: 'user',
  content,
  queued: true,
  localId,
});

function renderChat(chatId: string, ws: Ws) {
  setActiveWs(ws as never);
  return render(
    <MemoryRouter initialEntries={[`/chats/${chatId}`]}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={ws} />} />
      </Routes>
    </MemoryRouter>,
  );
}

function fakeWs(): { ws: Ws; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn();
  return { ws: { send, requestHistory() {} } as unknown as Ws, send };
}

const queuedMsgs = () =>
  screen.getAllByTestId('msg').filter((m) => m.getAttribute('data-queued') === 'true');

describe('ChatRoute — editing a queued message', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
    vi.useRealTimers();
  });

  it('clicking the queued text opens the editor pre-filled; Save fires chat.edit_queued_request', async () => {
    const { ws, send } = fakeWs();
    seed('c-qe', [queued('Q1', 'frist draft', 1), queued('Q2', 'second', 2)]);
    renderChat('c-qe', ws);

    fireEvent.click(queuedMsgs()[0]!.querySelector('[data-testid="msg-content"]')!);
    const input = screen.getByTestId('msg-edit-input') as HTMLTextAreaElement;
    expect(input.value).toBe('frist draft');
    fireEvent.change(input, { target: { value: 'first draft' } });
    fireEvent.click(screen.getByTestId('msg-edit-save'));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        type: 'chat.edit_queued_request',
        chatId: 'c-qe',
        localId: 'Q1',
        message: 'first draft',
      }),
    );
    // Never a fork: the queued turn has no place in the transcript yet.
    expect(
      send.mock.calls.some(([e]) => (e as { type: string }).type === 'chat.fork_request'),
    ).toBe(false);
    expect(screen.queryByTestId('msg-edit-input')).toBeNull();
  });

  it("the host's chat.queued re-announce updates the entry in place without reordering the queue", () => {
    const { ws } = fakeWs();
    seed('c-qe-echo', [queued('Q1', 'one', 1), queued('Q2', 'two', 2)]);
    renderChat('c-qe-echo', ws);
    act(() => {
      useChatStore.getState().applyEvents([
        {
          type: 'chat.queued',
          chatId: 'c-qe-echo',
          localId: 'Q1',
          message: 'one, edited',
          queueSeq: 1,
        },
      ]);
    });
    const shown = queuedMsgs();
    expect(shown[0]).toHaveTextContent('one, edited');
    expect(shown[1]).toHaveTextContent('two');
  });

  it('Cancel puts the queued message back untouched and sends nothing', () => {
    const { ws, send } = fakeWs();
    seed('c-qe-cancel', [queued('Q1', 'keep me', 1)]);
    renderChat('c-qe-cancel', ws);
    fireEvent.click(screen.getByTestId('msg-content'));
    fireEvent.change(screen.getByTestId('msg-edit-input'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByTestId('msg-edit-cancel'));
    expect(send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: expect.stringMatching(/queue/) }),
    );
    expect(queuedMsgs()[0]).toHaveTextContent('keep me');
  });

  it('a message that starts running mid-edit closes the editor, says so, and puts the edit in the composer', () => {
    const { ws, send } = fakeWs();
    seed('c-qe-race', [queued('Q1', 'original', 1)]);
    renderChat('c-qe-race', ws);
    fireEvent.click(screen.getByTestId('msg-content'));
    fireEvent.change(screen.getByTestId('msg-edit-input'), {
      target: { value: 'what I meant' },
    });
    act(() => {
      useChatStore
        .getState()
        .applyEvents([
          { type: 'chat.dequeued', chatId: 'c-qe-race', localId: 'Q1', reason: 'running' },
        ]);
    });
    expect(screen.queryByTestId('msg-edit-input')).toBeNull();
    expect(useUiStore.getState().errors.some((e) => /already sent/i.test(toastText(e)))).toBe(true);
    expect((screen.getByTestId('composer-input') as HTMLTextAreaElement).value).toBe(
      'what I meant',
    );
    expect(
      send.mock.calls.some(([e]) => (e as { type: string }).type === 'chat.edit_queued_request'),
    ).toBe(false);
  });

  it('an edit emptied of text on a message with no attachments removes it (chat.unqueue_request)', async () => {
    const { ws, send } = fakeWs();
    seed('c-qe-empty', [queued('Q1', 'drop me', 1)]);
    renderChat('c-qe-empty', ws);
    fireEvent.click(screen.getByTestId('msg-content'));
    fireEvent.change(screen.getByTestId('msg-edit-input'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('msg-edit-save'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        type: 'chat.unqueue_request',
        chatId: 'c-qe-empty',
        localId: 'Q1',
      }),
    );
    // It leaves the list when the server dequeues it, not before.
    expect(
      screen.queryAllByTestId('msg').filter((m) => m.getAttribute('data-queued')),
    ).toHaveLength(1);
  });
});

describe('ChatRoute — the type-ahead queue', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
  });

  const typeAndSend = (text: string): void => {
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };

  it('a message sent while the turn runs is sent and shows queued once the host says so', async () => {
    const { ws, send } = fakeWs();
    seed('c-q', [{ seq: 1, kind: 'message', role: 'assistant', content: 'working' }]);
    setActiveWs(ws as never);
    renderChat('c-q', ws);
    typeAndSend('do this next');
    const inputs = () =>
      send.mock.calls
        .map(([e]) => e as { type: string; localId?: string; message?: string })
        .filter((e) => e.type === 'chat.input');
    await waitFor(() => expect(inputs()).toHaveLength(1));
    const sent = inputs()[0]!;
    expect(sent.message).toBe('do this next');
    expect(sent.localId).toBeDefined();
    act(() => {
      useChatStore.getState().applyEvents([
        {
          type: 'chat.queued',
          chatId: 'c-q',
          localId: sent.localId!,
          message: 'do this next',
          queueSeq: 1,
        },
      ]);
    });
    expect(queuedMsgs()).toHaveLength(1);
    expect(queuedMsgs()[0]).toHaveTextContent('do this next');
  });

  it('drains in order: each message leaves the queue as it starts, the rest stay queued', () => {
    const { ws } = fakeWs();
    seed('c-q', [queued('Q1', 'one', 1), queued('Q2', 'two', 2), queued('Q3', 'three', 3)]);
    renderChat('c-q', ws);
    const dequeue = (localId: string) =>
      act(() => {
        useChatStore
          .getState()
          .applyEvents([{ type: 'chat.dequeued', chatId: 'c-q', localId, reason: 'running' }]);
      });
    expect(queuedMsgs().map((m) => m.textContent)).toEqual([
      expect.stringContaining('one'),
      expect.stringContaining('two'),
      expect.stringContaining('three'),
    ]);
    dequeue('Q1');
    expect(queuedMsgs().map((m) => m.textContent)).toEqual([
      expect.stringContaining('two'),
      expect.stringContaining('three'),
    ]);
    dequeue('Q2');
    dequeue('Q3');
    expect(queuedMsgs()).toHaveLength(0);
    expect(screen.getAllByTestId('msg').map((m) => m.textContent)).toEqual([
      expect.stringContaining('one'),
      expect.stringContaining('two'),
      expect.stringContaining('three'),
    ]);
  });

  it('remove asks the host to unqueue and the message leaves when it cancels', async () => {
    const { ws, send } = fakeWs();
    seed('c-q', [queued('Q1', 'keep', 1), queued('Q2', 'drop', 2)]);
    renderChat('c-q', ws);
    fireEvent.click(queuedMsgs()[1]!.querySelector('[data-testid="queued-remove"]')!);
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith({
        type: 'chat.unqueue_request',
        chatId: 'c-q',
        localId: 'Q2',
      }),
    );
    expect(queuedMsgs()).toHaveLength(2);
    act(() => {
      useChatStore
        .getState()
        .applyEvents([
          { type: 'chat.dequeued', chatId: 'c-q', localId: 'Q2', reason: 'cancelled' },
        ]);
    });
    expect(queuedMsgs()).toHaveLength(1);
    expect(queuedMsgs()[0]).toHaveTextContent('keep');
  });
});
