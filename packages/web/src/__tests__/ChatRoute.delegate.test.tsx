// spec/14 § Main chat panel — Delegate tool row: a `patch_delegate` call
// carries a live status pill (sourced from `chat.delegate_update`) and an
// "Open transcript" action, rather than collapsing like an ordinary tool
// call.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatRoute } from '../routes/ChatRoute.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { deliveryTracker } from '../lib/deliveryTracker.js';
import { setActiveWs } from '../api/ws.js';

const getDelegateHistory = vi.fn(async () => ({
  events: [
    { seq: 0, role: 'user', content: 'go do the thing' },
    { seq: 1, role: 'assistant', content: 'done, here is the result' },
  ],
}));

const delegateControl = vi.fn(
  async (
    _c: string,
    _d: string,
    _a: string,
  ): Promise<{ applied: boolean; spunOffChatId?: string }> => ({
    applied: true,
  }),
);

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    delegateControl: (c: string, d: string, a: string) => delegateControl(c, d, a),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    setGoal: vi.fn(async () => undefined),
    setReminder: vi.fn(async () => undefined),
    getDelegateHistory: (...args: unknown[]) =>
      (getDelegateHistory as unknown as (...a: unknown[]) => Promise<unknown>)(...args),
  },
}));

function seed(): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'parent chat',
      folder: 'foo',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      disabled: false,
      lastUpdated: 0,
      goal: null,
      reminder: null,
      pendingWake: null,
      todos: [],
    },
  ]);
}

function renderChat(retry: number | false = false): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/chats/c1']}>
        <Routes>
          <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function emitDelegateCall(tool: string, result: unknown): void {
  useChatStore.getState().applyEvent({
    type: 'chat.tool_call',
    chatId: 'c1',
    seq: 1,
    tool,
    args: { prompt: 'go do the thing' },
    callId: 'call-1',
  });
  useChatStore.getState().applyEvent({
    type: 'chat.tool_result',
    chatId: 'c1',
    seq: 2,
    callId: 'call-1',
    result,
  } as never);
}

describe('ChatRoute — agent return row', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    deliveryTracker.reset();
  });

  it('renders a delivered agent result as a muted system row, expandable, not a user bubble', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 5,
      role: 'user',
      content: '[from Folk history; agent sub-1] The full result',
      origin: 'machine',
    } as never);
    renderChat();
    const row = screen.getByTestId('agent-return');
    expect(row.textContent).toContain('Agent returned: Folk history');
    expect(screen.queryByText(/\[from /)).toBeNull();
    fireEvent.click(row.querySelector('button')!);
    expect(screen.getByText('The full result')).toBeDefined();
  });

  it('renders a QUEUED agent result the same way', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.queued',
      chatId: 'c1',
      localId: 'q1',
      message: '[from Folk history; agent sub-1] queued result',
      queueSeq: 1,
    } as never);
    renderChat();
    expect(screen.getByTestId('agent-return').textContent).toContain(
      'Agent returned: Folk history',
    );
  });
});

describe('ChatRoute — patch_delegate tool row', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    getDelegateHistory.mockClear();
  });
  afterEach(() => {
    cleanup();
    deliveryTracker.reset();
    setActiveWs(null);
  });

  it('shows a fixed Started pill and Open transcript link once the ack lands', () => {
    seed();
    emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
    renderChat();
    expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Started');
    expect(screen.getByTestId('tool-call-summary')).toBeDefined();
  });

  it('falls back to the ordinary disclosure row before the ack has landed', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_delegate',
      args: { prompt: 'go do the thing' },
      callId: 'call-1',
    });
    renderChat();
    expect(screen.getByTestId('tool-source').textContent).toBe('Agents');
    expect(screen.getByTestId('tool-call')).toBeDefined();
  });

  it('shows the spawn as Started when the child settles, and its live state while it runs again', () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    renderChat();
    for (const [seq, status, label] of [
      [3, 'done', 'Started'],
      [4, 'running', 'Running'],
      [5, 'awaiting-permission', 'Awaiting permission'],
      [6, 'failed', 'Started'],
    ] as const) {
      act(() => {
        useChatStore.getState().applyEvent({
          type: 'chat.delegate_update',
          chatId: 'c1',
          delegateId: 'sub-1',
          label: 'draft the email',
          status,
          seq,
        });
      });
      expect(screen.getByTestId('tool-source').textContent).toBe(`Agents · ${label}`);
    }
  });

  it('a delegate_update for a DIFFERENT subagent id leaves this row alone', () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    renderChat();
    act(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.delegate_update',
        chatId: 'c1',
        delegateId: 'sub-2',
        label: 'something else',
        status: 'done',
        seq: 3,
      });
    });
    expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Started');
  });

  it('a waiting patch_agent call with no result yet opens its running child from the live update', async () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_agent',
      args: { prompt: 'go do the thing', title: 'draft the email' },
      callId: 'call-1',
    });
    useChatStore.getState().applyEvent({
      type: 'chat.delegate_update',
      chatId: 'c1',
      delegateId: 'sub-1',
      label: 'draft the email',
      status: 'running',
      seq: 2,
    });
    renderChat();
    expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Running');
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1');
    await waitFor(() => {
      expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(2);
    });
  });

  it('is a collapsible row: collapsed by default, expands inline to the read-only transcript, collapses again', async () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    renderChat();
    const toggle = screen.getByTestId('tool-call-summary');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(getDelegateHistory).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delegate-transcript-stream')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1');
    await waitFor(() => {
      expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(2);
    });
    const stream = screen.getByTestId('delegate-transcript-stream');
    expect(stream.textContent).toContain('go do the thing');
    expect(stream.textContent).toContain('done, here is the result');
    // Inline in the transcript: no dialog, no overlay, no composer, no permission cards.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('delegate-transcript-overlay')).toBeNull();
    expect(screen.queryByTestId('stp-permission-card')).toBeNull();
    expect(screen.getByTestId('tool-call').contains(stream)).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('delegate-transcript-stream')).toBeNull();
  });

  it("a failed transcript fetch shows the error straight away, without the app's retry stretching the wait", async () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    getDelegateHistory.mockRejectedValueOnce(new Error('daemon_timeout'));
    // main.tsx runs queries with retry: 1; each attempt can sit out a 5s host timeout.
    renderChat(1);
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    await waitFor(() => {
      expect(screen.getByText("Couldn't load transcript.")).toBeTruthy();
    });
    expect(getDelegateHistory).toHaveBeenCalledTimes(1);
  });

  it('a poll of a running subagent asks only for events after the last one held, and appends them', async () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    renderChat();
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    await waitFor(() => {
      expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(2);
    });
    getDelegateHistory.mockResolvedValueOnce({
      events: [{ seq: 2, role: 'assistant', content: 'one more thing' }],
    });
    await waitFor(
      () => {
        expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1', 2);
      },
      { timeout: 5000 },
    );
    await waitFor(() => {
      expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(3);
    });
    expect(screen.getByTestId('delegate-transcript-stream').textContent).toContain(
      'go do the thing',
    );
  }, 10_000);

  it('reads the ack out of an MCP text block, not just a direct object', () => {
    seed();
    emitDelegateCall('patch_delegate', {
      content: [{ type: 'text', text: JSON.stringify({ id: 'sub-1', label: 'draft the email' }) }],
    });
    renderChat();
    expect(screen.getByTestId('tool-source')).toBeDefined();
  });

  it('leaves patch_delegate_list / patch_delegate_stop on the ordinary collapsed row', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_delegate_list',
      args: {},
      callId: 'call-1',
    });
    renderChat();
    expect(document.querySelector('[data-delegate]')).toBeNull();
  });

  describe('running delegate card', () => {
    function update(
      id: string,
      label: string,
      status: 'running' | 'done',
      seq: number,
      paused?: boolean,
    ): void {
      act(() => {
        useChatStore.getState().applyEvent({
          type: 'chat.delegate_update',
          chatId: 'c1',
          delegateId: id,
          label,
          status,
          seq,
          ...(paused ? { paused } : {}),
        });
      });
    }
    function spawn(title: string, callId = 'call-1'): void {
      act(() => {
        useChatStore.getState().applyEvent({
          type: 'chat.tool_call',
          chatId: 'c1',
          seq: 1,
          tool: 'mcp__patch__patch_agent',
          args: { title, prompt: 'go do the thing' },
          callId,
        });
      });
    }

    it('a running delegate shows once, as its card, with no strip or bar', () => {
      seed();
      renderChat();
      spawn('draft the email');
      update('sub-1', 'draft the email', 'running', 1);
      const card = screen.getByTestId('tool-call');
      expect(card.dataset['delegate']).toBe('true');
      expect(card.textContent).toContain('draft the email');
      expect(card.textContent).toContain('Running');
      expect(screen.queryByTestId('delegate-strip')).toBeNull();
      expect(screen.queryByTestId('agent-running-bar')).toBeNull();
      update('sub-1', 'draft the email', 'done', 2);
      expect(screen.queryByTestId('agent-stop')).toBeNull();
    });

    it('keeps the controls on a background delegate whose spawn call has returned', () => {
      seed();
      renderChat();
      emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
      expect(screen.queryByTestId('agent-stop')).toBeNull();
      update('sub-1', 'draft the email', 'running', 1);
      expect(screen.getByTestId('agent-stop')).toBeTruthy();
      expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Running');
      update('sub-1', 'draft the email', 'done', 2);
      expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Started');
    });

    it('the card controls the agent: pause, resume once paused, stop, open as its own chat', async () => {
      seed();
      renderChat();
      spawn('draft the email');
      update('sub-1', 'draft the email', 'running', 1);

      fireEvent.click(screen.getByTestId('agent-pause'));
      await waitFor(() => expect(delegateControl).toHaveBeenCalledWith('c1', 'sub-1', 'pause'));
      expect(screen.queryByTestId('agent-resume')).toBeNull();

      update('sub-1', 'draft the email', 'running', 2, true);
      expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Paused');
      fireEvent.click(screen.getByTestId('agent-resume'));
      await waitFor(() => expect(delegateControl).toHaveBeenCalledWith('c1', 'sub-1', 'resume'));

      fireEvent.click(screen.getByTestId('agent-stop'));
      await waitFor(() => expect(delegateControl).toHaveBeenCalledWith('c1', 'sub-1', 'stop'));

      fireEvent.click(screen.getByTestId('agent-spin-off'));
      await waitFor(() => expect(delegateControl).toHaveBeenCalledWith('c1', 'sub-1', 'spin-off'));
    });

    it('says so when a control fails rather than hiding it', async () => {
      seed();
      renderChat();
      spawn('draft the email');
      update('sub-1', 'draft the email', 'running', 1);
      delegateControl.mockRejectedValueOnce(new Error('daemon_timeout'));
      fireEvent.click(screen.getByTestId('agent-stop'));
      expect((await screen.findByTestId('delegate-action-error')).textContent).toContain(
        'daemon_timeout',
      );
    });

    it('opens the subagent read-only transcript from the card', async () => {
      seed();
      renderChat();
      spawn('draft the email');
      update('sub-1', 'draft the email', 'running', 1);
      fireEvent.click(screen.getByTestId('tool-call-summary'));
      expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1');
      await waitFor(() => {
        expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(2);
      });
    });
  });
});
