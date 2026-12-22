// spec/14 § Main chat panel — Delegate tool row: a `patch_delegate` call
// carries a live status pill (sourced from `chat.running`) and an
// "Open transcript" action, rather than collapsing like an ordinary tool
// call.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { api as clientApi, useChatStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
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
      lastActivityAt: 0,
      goalSet: null,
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

function publish(
  id: string,
  label: string,
  status: 'running' | 'awaiting-permission' | 'paused' | 'done' | 'failed',
  extra: { callId?: string; lastActivityAt?: number } = {},
): void {
  const ended = status === 'done' || status === 'failed';
  act(() => {
    useChatStore.getState().applyEvent({
      type: 'chat.running',
      chatId: 'c1',
      items: [
        {
          kind: 'agent',
          id,
          label,
          status,
          startedAt: 1,
          canStop: !ended,
          ...(ended ? { endedAt: 2 } : {}),
          ...extra,
        },
      ],
    } as never);
  });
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
    useChatStore.getState().show('c1');
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
  });

  it('renders a delivered agent result as a muted system row, expandable, not a user bubble', () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 5,
      role: 'user',
      content: '[from Folk history; agent sub-1] The full result',
      line: {
        type: 'agent_returned',
        title: 'Folk history',
        id: 'sub-1',
        reply: 'The full result',
      },
    } as never);
    renderChat();
    const row = document.querySelector('[data-line-type="agent_returned"]') as HTMLElement;
    expect(row.textContent).toContain('Agent returned');
    expect(row.textContent).toContain('Folk history');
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
    const row = document.querySelector('[data-line-type="agent_returned"]');
    expect(row?.textContent).toContain('Agent returned');
    expect(row?.textContent).toContain('Folk history');
  });
});

describe('ChatRoute — patch_delegate tool row', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
    getDelegateHistory.mockClear();
    vi.spyOn(clientApi, 'getDelegateHistory').mockImplementation(
      getDelegateHistory as unknown as typeof clientApi.getDelegateHistory,
    );
  });
  afterEach(() => {
    cleanup();
    resetOutbox();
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
    for (const [status, label] of [
      ['done', 'Started'],
      ['running', 'Running'],
      ['awaiting-permission', 'Awaiting permission'],
      ['failed', 'Started'],
    ] as const) {
      publish('sub-1', 'draft the email', status);
      expect(screen.getByTestId('tool-source').textContent).toBe(`Agents · ${label}`);
    }
  });

  it('a running list naming a DIFFERENT subagent id leaves this row alone', () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    renderChat();
    publish('sub-2', 'something else', 'done');
    expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Started');
  });

  it('a waiting patch_agent call with no result yet opens its running child from the running list, matched by call id', async () => {
    seed();
    useChatStore.getState().applyEvent({
      type: 'chat.tool_call',
      chatId: 'c1',
      seq: 1,
      tool: 'mcp__patch__patch_agent',
      args: { prompt: 'go do the thing', title: 'draft the email' },
      callId: 'call-1',
    });
    publish('sub-1', 'draft the email', 'running', { callId: 'call-1' });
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

  it('refetches only when the agent reports new activity, asking for events after the last one held', async () => {
    seed();
    emitDelegateCall('patch_delegate', { id: 'sub-1', label: 'draft the email' });
    publish('sub-1', 'draft the email', 'running', { lastActivityAt: 10 });
    renderChat();
    fireEvent.click(screen.getByTestId('tool-call-summary'));
    await waitFor(() => {
      expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(2);
    });
    expect(getDelegateHistory).toHaveBeenCalledTimes(1);
    getDelegateHistory.mockResolvedValueOnce({
      events: [{ seq: 2, role: 'assistant', content: 'one more thing' }],
    });
    publish('sub-1', 'draft the email', 'running', { lastActivityAt: 20 });
    await waitFor(() => {
      expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1', 2);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(3);
    });
    expect(getDelegateHistory).toHaveBeenCalledTimes(2);
  });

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
    function update(id: string, label: string, status: 'running' | 'paused' | 'done'): void {
      publish(id, label, status, { callId: 'call-1' });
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
      update('sub-1', 'draft the email', 'running');
      const card = screen.getByTestId('tool-call');
      expect(card.dataset['delegate']).toBe('true');
      expect(card.textContent).toContain('draft the email');
      expect(card.textContent).toContain('Running');
      expect(screen.queryByTestId('delegate-strip')).toBeNull();
      expect(screen.queryByTestId('agent-running-bar')).toBeNull();
      update('sub-1', 'draft the email', 'done');
      expect(screen.queryByTestId('agent-stop')).toBeNull();
    });

    it('keeps the controls on a background delegate whose spawn call has returned', () => {
      seed();
      renderChat();
      emitDelegateCall('mcp__patch__patch_delegate', { id: 'sub-1', label: 'draft the email' });
      expect(screen.queryByTestId('agent-stop')).toBeNull();
      update('sub-1', 'draft the email', 'running');
      expect(screen.getByTestId('agent-stop')).toBeTruthy();
      expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Running');
      update('sub-1', 'draft the email', 'done');
      expect(screen.getByTestId('tool-source').textContent).toBe('Agents · Started');
    });

    it('the card controls the agent: pause, resume once paused, stop, open as its own chat', async () => {
      seed();
      renderChat();
      spawn('draft the email');
      update('sub-1', 'draft the email', 'running');

      fireEvent.click(screen.getByTestId('agent-pause'));
      await waitFor(() => expect(delegateControl).toHaveBeenCalledWith('c1', 'sub-1', 'pause'));
      expect(screen.queryByTestId('agent-resume')).toBeNull();

      update('sub-1', 'draft the email', 'paused');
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
      update('sub-1', 'draft the email', 'running');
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
      update('sub-1', 'draft the email', 'running');
      fireEvent.click(screen.getByTestId('tool-call-summary'));
      expect(getDelegateHistory).toHaveBeenCalledWith('c1', 'sub-1');
      await waitFor(() => {
        expect(screen.getAllByTestId('delegate-transcript-msg')).toHaveLength(2);
      });
    });
  });
});
