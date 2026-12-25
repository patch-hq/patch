import { deriveBadge } from '@patch/wire';
// A tool call that has not returned shows it is running (spinner + elapsed
// time), and the sidebar badge stays `working` until the call returns, even if
// the host's `activity` has gone idle.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { RoutedChat as ChatRoute } from './helpers/routedChat.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { resetOutbox } from '../lib/outbox.js';
import { useUiStore } from '../stores/uiStore.js';
import { act } from '@testing-library/react';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
    markBatchOpened: vi.fn(async () => ({ batch: null, carryover: [] })),
    getFileContent: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    getFileContentAtHead: vi.fn(async () => ({ path: '', content: '', size: 0 })),
    skills: vi.fn(async () => ({ skills: [] })),
    setGoal: vi.fn(async () => undefined),
    setReminder: vi.fn(async () => undefined),
  },
}));

const NOW = 1_800_000_000_000;

function seed(): void {
  useChatStore.getState().hydrate([
    {
      chatId: 'c1',
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'deploy',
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

function renderChat(): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={['/chats/c1']}>
      <Routes>
        <Route path="/chats/:chatId" element={<ChatRoute ws={null} />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('running tool call', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetOutbox();
    setActiveWs(null);
  });

  const call = {
    type: 'chat.tool_call' as const,
    chatId: 'c1',
    seq: 1,
    tool: 'Bash',
    args: { command: 'grep -r token ~', description: 'Search home' },
    callId: 'call-1',
    startedAt: NOW,
  };

  const userMsg = {
    type: 'chat.message' as const,
    chatId: 'c1',
    seq: 0,
    role: 'user' as const,
    content: 'go',
    createdAt: NOW - 224_000,
  };

  // One stopwatch for the whole turn, in place of the clock time; no step clock.
  it('shows only the whole turn as a stopwatch on a running call', () => {
    seed();
    useChatStore.getState().applyEvent(userMsg as never);
    useChatStore.getState().applyEvent({ ...call, startedAt: NOW - 5_000 });
    renderChat();
    expect(screen.getByTestId('tool-running-turn').textContent).toBe('3:44');
    expect(screen.queryByTestId('tool-running-elapsed')).toBeNull();
  });

  it('shows no clock when the turn start is unknown', () => {
    seed();
    useChatStore.getState().applyEvent({ ...call, startedAt: NOW - 5_000 });
    renderChat();
    expect(screen.queryByTestId('tool-running-turn')).toBeNull();
  });

  it.each(['AskUserQuestion', 'mcp__patch__patch_ask_human'])(
    'shows no timer on a %s question',
    (tool) => {
      seed();
      useChatStore.getState().applyEvent({ ...call, tool, args: { questions: [] } });
      renderChat();
      expect(screen.queryByTestId('tool-running')).toBeNull();
    },
  );

  // Reported 7 Oct 2026: a Bash call waiting for Approve/Deny showed a running
  // timer although nothing was running. The call has not started until it is
  // approved, and the card must show the command being approved.
  it('shows no timer while the call waits for approval, and the approval card names the command', () => {
    seed();
    useChatStore.getState().applyEvent(call);
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: 'Bash', args: call.args, description: 'Search home' },
      seq: 2,
    });
    renderChat();
    expect(screen.queryByTestId('tool-running')).toBeNull();
    expect(screen.getByTestId('permission-command').textContent).toBe('grep -r token ~');
  });

  it('starts the timer once the approval is resolved', () => {
    seed();
    useChatStore.getState().applyEvent({ ...userMsg, createdAt: NOW } as never);
    useChatStore.getState().applyEvent(call);
    useChatStore.getState().applyEvent({
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r1',
      request: { tool: 'Bash', args: call.args },
      seq: 2,
    });
    useChatStore.getState().resolvePermission('c1', 'r1', 'approve');
    renderChat();
    expect(screen.getByTestId('tool-running')).toBeTruthy();
  });

  it('shows the turn stopwatch on an unreturned call; the sidebar shows the server status', () => {
    seed();
    useChatStore.getState().applyEvent({ ...userMsg, createdAt: NOW } as never);
    useChatStore.getState().applyEvent(call);
    // The open call is the call's own row; the badge is the server's status.
    expect(deriveBadge(useChatStore.getState().chats['c1']!)).not.toBe('working');
    renderChat();
    expect(screen.getByTestId('tool-running')).toBeTruthy();
    expect(screen.getByTestId('tool-running-turn').textContent).toBe('0:00');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('tool-running-turn').textContent).toBe('0:05');
  });

  it('drops the running state and the working badge once the result lands', () => {
    seed();
    useChatStore.getState().applyEvent(call);
    useChatStore.getState().applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      tool: 'Bash',
      result: 'ok',
      callId: 'call-1',
    });
    expect(deriveBadge(useChatStore.getState().chats['c1']!)).not.toBe('working');
    renderChat();
    expect(screen.queryByTestId('tool-running')).toBeNull();
  });

  it('clears the open call when the turn is stopped', () => {
    seed();
    useChatStore.getState().applyEvent(call);
    useChatStore.getState().applyEvent({ type: 'chat.stopped', chatId: 'c1' } as never);
    expect(deriveBadge(useChatStore.getState().chats['c1']!)).not.toBe('working');
  });

  // Reported 6 Oct 2026: cancelling a command while another message was
  // already queued behind it PROMOTES that queued turn instead of settling
  // the chat idle, so `activity` is still `running` when `chat.stopped`
  // lands (spec/09 § A turn the user stopped). The cancelled call's own row
  // must still drop its spinner — it must not keep reading as running (or
  // stuck) for as long as the turn that replaced it happens to run.
  it('stops the cancelled call from reading as running when the stop promotes a queued turn', () => {
    seed();
    useChatStore.getState().applyEvent(call);
    // The turn is still running (a promote never dips through idle) when
    // `chat.stopped` lands — see spec/09 § A turn the user stopped.
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      permissionMode: 'bypassPermissions' as const,
      chatId: 'c1',
      chatStatus: { state: 'running', since: 0 },
      lastUpdated: 1,
      lastActivityAt: 1,
    });
    useChatStore.getState().applyEvent({ type: 'chat.stopped', chatId: 'c1' } as never);
    expect(useChatStore.getState().chats['c1']!.chatStatus?.state).toBe('running');
    renderChat();
    expect(screen.queryByTestId('tool-running')).toBeNull();
  });
  // A cancelled call has no result in the log, so reopening the chat replays it
  // as an unreturned call. The user message that followed proves it is over.
  it('does not read a replayed cancelled call as running once a later user message follows', () => {
    seed();
    useChatStore.getState().applyEvent(call);
    useChatStore.getState().applyEvent({
      type: 'chat.message',
      chatId: 'c1',
      seq: 2,
      role: 'user',
      content: 'try something else',
    } as never);
    renderChat();
    expect(screen.queryByTestId('tool-running')).toBeNull();
  });

  it('shows the running spinner on a collapsed group holding an unreturned call', () => {
    seed();
    useChatStore.getState().applyEvent({ ...userMsg, createdAt: NOW } as never);
    useChatStore.getState().applyEvent({ ...call, callId: 'call-0', seq: 1 });
    useChatStore.getState().applyEvent({
      type: 'chat.tool_result',
      chatId: 'c1',
      seq: 2,
      tool: 'Bash',
      result: 'ok',
      callId: 'call-0',
    });
    useChatStore.getState().applyEvent({ ...call, callId: 'call-1', seq: 3 });
    renderChat();
    const group = screen.getByTestId('tool-group');
    expect(group.getAttribute('data-open')).toBe('false');
    expect(screen.getByTestId('tool-running')).toBeTruthy();
  });

  // 12 Nov 2026: a growing run showed only a vague AI label ("Investigating…")
  // that lagged several calls behind, so a working chat looked stuck.
  it('shows the newest call beside the label of a live collapsed run, not once it is final', () => {
    seed();
    const store = useChatStore.getState();
    store.applyEvent(call);
    store.applyEvent({
      ...call,
      seq: 2,
      callId: 'call-2',
      args: { command: 'ls', description: 'List the repo' },
    });
    store.applyEvent({
      type: 'chat.tool_run_summary',
      chatId: 'c1',
      callIds: ['call-1'],
      summary: 'Investigating…',
      live: true,
      seq: 3,
    });
    renderChat();
    expect(screen.getByTestId('tool-source').textContent).toBe('List the repo');
    act(() => {
      store.applyEvent({
        type: 'chat.tool_result',
        chatId: 'c1',
        callId: 'call-1',
        result: 'ok',
        seq: 4,
      } as never);
      store.applyEvent({
        type: 'chat.tool_result',
        chatId: 'c1',
        callId: 'call-2',
        result: 'ok',
        seq: 5,
      } as never);
      store.applyEvent({
        type: 'chat.tool_run_summary',
        chatId: 'c1',
        callIds: ['call-1', 'call-2'],
        summary: 'Looked around',
        seq: 6,
      });
    });
    expect(screen.getByTestId('tool-source').textContent).toBe('Terminal');
  });
});

describe('a running command', () => {
  const sent: unknown[] = [];
  beforeEach(() => {
    sent.length = 0;
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs({ send: (e: unknown) => sent.push(e) } as never);
  });
  afterEach(() => {
    cleanup();
    setActiveWs(null);
  });
  const call = {
    type: 'chat.tool_call' as const,
    chatId: 'c1',
    seq: 1,
    tool: 'Bash',
    args: { command: 'sleep 100' },
    callId: 'call-cancel',
    startedAt: Date.now(),
  };

  it('a running Bash call has no control of its own: Stop is the only way to end it', () => {
    seed();
    useChatStore.getState().applyEvent(call);
    renderChat();
    expect(screen.getByTestId('tool-call').getAttribute('data-state')).toBe('working');
    expect(screen.queryByTestId('tool-cancel')).toBeNull();
  });

  it('a call that fails shows the box failed with the reason under it, whichever tool it was', () => {
    seed();
    const reason = `"Voice e2e target" is this call's own chat: pass it to the chat's agent instead.`;
    useChatStore.getState().applyEvent({
      ...call,
      tool: 'mcp__voice__send_to_chat',
      args: { chat: 'self', message: 'hi' },
      callId: 'call-refused',
    });
    renderChat();
    expect(screen.queryByTestId('tool-call-failure')).toBeNull();
    act(() => {
      useChatStore.getState().applyEvent({
        type: 'chat.tool_result',
        chatId: 'c1',
        tool: 'mcp__voice__send_to_chat',
        callId: 'call-refused',
        result: reason,
        isError: true,
        seq: 2,
      });
    });
    expect(screen.getByTestId('tool-call-failure').textContent).toBe(reason);
    expect(screen.getByTestId('tool-call').getAttribute('data-state')).toBe('failed');
  });

  // 10 Dec 2026: a run whose first call timed out but whose retries succeeded
  // still wore the red warning. Only the latest result decides.
  it.each([
    ['an earlier failure the run recovered from', [true, false, false], 'done'],
    ['a failure at the end of the run', [false, false, true], 'failed'],
    ['a run where every call failed', [true, true], 'failed'],
  ] as const)('marks a collapsed group by its latest result: %s', (_name, errors, expected) => {
    seed();
    const store = useChatStore.getState();
    errors.forEach((isError, i) => {
      const callId = `g-${i}`;
      store.applyEvent({ ...call, callId, seq: i * 2 + 1 });
      store.applyEvent({
        type: 'chat.tool_result',
        chatId: 'c1',
        seq: i * 2 + 2,
        tool: 'Bash',
        result: isError ? 'timed out' : 'ok',
        isError,
        callId,
      });
    });
    renderChat();
    expect(screen.getByTestId('tool-group').getAttribute('data-state')).toBe(expected);
  });
});

function armMonitor(): void {
  useChatStore.getState().applyEvent({
    type: 'chat.tool_call',
    chatId: 'c1',
    seq: 1,
    tool: 'Monitor',
    args: {
      command: 'tail -f deploy.log | grep --line-buffered ERROR',
      description: 'errors in deploy.log',
      persistent: true,
    },
    callId: 'call-1',
  });
  useChatStore.getState().applyEvent({
    type: 'chat.tool_result',
    chatId: 'c1',
    seq: 2,
    tool: 'Monitor',
    callId: 'call-1',
    result: 'Monitor started (task task_7f3, persistent — runs until TaskStop or session end).',
  });
}

describe('ChatRoute — monitors (historical replay)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    useChatStore.getState()._reset();
    useChatStore.getState().show('c1');
    useUiStore.getState().clearToasts();
    useUiStore.getState().setRunningListShowEnded(false);
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    setActiveWs(null);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetOutbox();
    setActiveWs(null);
  });

  it('renders the Monitor call as a tool call naming what it watches', () => {
    seed();
    armMonitor();
    renderChat();
    const rows = screen.getAllByTestId('tool-call');
    const text = rows.map((r) => r.textContent ?? '').join('\n');
    expect(text).toContain('Watching errors in deploy.log');
    expect(text).toContain('tail -f deploy.log');
  });

  it('does not add an agents chip for a replayed Monitor call', () => {
    seed();
    armMonitor();
    renderChat();
    expect(screen.queryByTestId('agents-chip')).toBeNull();
  });
});
