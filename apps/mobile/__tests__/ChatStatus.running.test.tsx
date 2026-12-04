// The Running tier (spec/15 § Chat detail → Status): background commands, stray processes, job
// ticks and the agent's browser, each reported as a running item counted under the one spinner.
// (Delegate agents are covered in chatDetail.delegate.test.tsx.)

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { StrayProcessRow, WatchTaskRow } from '@patch/wire';
import {
  renderRN,
  queryHost,
  findHost,
  findAllHost,
  byTestId,
  hasText,
  actSync,
  textOf,
} from './testUtils/render';
import { useChatStore } from '../src/stores/chatStore';
import { useBrowserHandoffStore } from '../src/stores/browserHandoffStore';
import { useUiStore } from '../src/stores/uiStore';
import { routerMock } from './stubs/expo-router';
import { openRow, openSheet } from './testUtils/status';

const ws = vi.hoisted(() => ({ safeSend: vi.fn(), send: vi.fn() }));
vi.mock('../src/api/ws', () => ({ getWs: () => ws }));

const apiMocks = vi.hoisted(() => ({
  watchList: vi.fn(async () => ({ tasks: [] as WatchTaskRow[] })),
  watchStop: vi.fn(async () => ({ stopped: true })),
  watchOutput: vi.fn(async () => ({ output: '' })),
  strayProcesses: vi.fn(async () => ({ processes: [] as StrayProcessRow[] })),
  strayProcessStop: vi.fn(),
  chatJobTicks: vi.fn(async () => ({ jobs: [] as unknown[] })),
  getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
}));
vi.mock('../src/api/rest', () => ({ api: apiMocks }));

const { ChatStatus } = await import('../src/components/chat/status/ChatStatus');

function Harness({ chatId = 'c1' }: { chatId?: string }): React.ReactElement {
  const row = useChatStore((s) => s.chats[chatId]);
  return <ChatStatus chatId={chatId} row={row} onReviewPending={() => {}} />;
}

function seed(chatId = 'c1'): void {
  useChatStore.getState().hydrate([
    {
      chatId,
      hostId: 'd1',
      permissionMode: 'bypassPermissions' as const,
      name: 'deploy',
      folder: 'foo',
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      pinnedAt: null,
      lastUpdated: 0,
    },
  ]);
}

function setLiveCount(n: number): void {
  useChatStore.getState().applyEvent({
    type: 'chat.state',
    chatId: 'c1',
    permissionMode: 'bypassPermissions',
    chatStatus: { state: 'idle', since: 0 },
    lastUpdated: Date.now(),
    backgroundTasks: n,
  });
}

const task = (over: Partial<WatchTaskRow> = {}): WatchTaskRow => ({
  taskId: 't1',
  description: 'Build web package to compile CSS',
  command: 'pnpm --filter @patch/web build',
  outputFile: '/data/chats/c1/watch/t1.output',
  status: 'running',
  startedAt: 0,
  ...over,
});

const tick = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  useChatStore.getState()._reset();
  useBrowserHandoffStore.getState().reset();
  useUiStore.setState({ errors: [] });
  routerMock.push.mockClear();
  ws.safeSend.mockReset();
  for (const m of Object.values(apiMocks)) m.mockClear();
  apiMocks.watchList.mockResolvedValue({ tasks: [] });
  apiMocks.watchStop.mockResolvedValue({ stopped: true });
  apiMocks.watchOutput.mockResolvedValue({ output: '' });
  apiMocks.strayProcesses.mockResolvedValue({ processes: [] });
  apiMocks.chatJobTicks.mockResolvedValue({ jobs: [] });
  seed();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('background commands', () => {
  it('nothing renders, and nothing is polled, when the chat has none running', async () => {
    const r = renderRN(<Harness />);
    await tick();
    expect(queryHost(r.root, byTestId('status-line'))).toBeNull();
    expect(apiMocks.watchList).not.toHaveBeenCalled();
  });

  it('appears the moment chat.state reports a count; the sheet lists it as a command with its clock', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    apiMocks.watchList.mockResolvedValue({
      tasks: [task({ startedAt: 1_800_000_000_000 - 3_000 })],
    });
    const r = renderRN(<Harness />);
    await act(async () => {
      setLiveCount(1);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hasText(findHost(r.root, byTestId('status-running')), '1')).toBe(true);
    openSheet(r);
    const row = findHost(r.root, byTestId('status-task'));
    expect(hasText(row, 'Build web package to compile CSS')).toBe(true);
    expect(hasText(row, 'command')).toBe(true);
    expect(hasText(row, '3s')).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(hasText(findHost(r.root, byTestId('status-task')), '5s')).toBe(true);
  });

  it('expanding a row shows the full text and log; Terminal tails its output file', async () => {
    apiMocks.watchList.mockResolvedValue({ tasks: [task()] });
    apiMocks.watchOutput.mockResolvedValue({ output: 'compiling\nlinking' });
    setLiveCount(1);
    const r = renderRN(<Harness />);
    await tick();
    openRow(r, 'status-task');
    await tick();
    expect(textOf(findHost(r.root, byTestId('background-task-modal-command')))).toBe(
      'pnpm --filter @patch/web build',
    );
    expect(textOf(findHost(r.root, byTestId('background-task-modal-log-text')))).toBe(
      'compiling\nlinking',
    );
    actSync(() => findHost(r.root, byTestId('status-task-terminal')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/hosts/[hostId]/terminal',
      params: {
        hostId: 'd1',
        folder: 'foo',
        command: "tail -n 200 -f '/data/chats/c1/watch/t1.output'",
      },
    });
  });

  it('says so when the log cannot be loaded', async () => {
    apiMocks.watchList.mockResolvedValue({ tasks: [task()] });
    apiMocks.watchOutput.mockRejectedValue(new Error('daemon_timeout'));
    setLiveCount(1);
    const r = renderRN(<Harness />);
    await tick();
    openRow(r, 'status-task');
    await tick();
    expect(textOf(findHost(r.root, byTestId('background-task-modal-log-error')))).toContain(
      'daemon_timeout',
    );
  });

  it('Stop calls watchStop for that task; a refusal is reported', async () => {
    apiMocks.watchList.mockResolvedValue({ tasks: [task()] });
    setLiveCount(1);
    const r = renderRN(<Harness />);
    await tick();
    openRow(r, 'status-task');
    await act(async () => {
      findHost(r.root, byTestId('status-task-stop')).props.onPress();
      await Promise.resolve();
    });
    expect(apiMocks.watchStop).toHaveBeenCalledWith('c1', 't1');
    apiMocks.watchStop.mockRejectedValueOnce(new Error('nope'));
    await act(async () => {
      findHost(r.root, byTestId('status-task-stop')).props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useUiStore.getState().errors.at(-1)?.message).toBe('stopping the task failed: nope');
  });

  it('Stop all appears only with two or more running, and stops each', async () => {
    apiMocks.watchList.mockResolvedValue({ tasks: [task({ taskId: 't1' })] });
    setLiveCount(1);
    const one = renderRN(<Harness />);
    await tick();
    openSheet(one);
    expect(queryHost(one.root, byTestId('status-stop-all'))).toBeNull();
    one.unmount();

    apiMocks.watchList.mockResolvedValue({
      tasks: [
        task({ taskId: 't1' }),
        task({ taskId: 't2' }),
        task({ taskId: 't3', status: 'exited' }),
      ],
    });
    setLiveCount(2);
    const r = renderRN(<Harness />);
    await tick();
    openSheet(r);
    await act(async () => {
      findHost(r.root, byTestId('status-stop-all')).props.onPress();
      await Promise.resolve();
    });
    expect(apiMocks.watchStop).toHaveBeenCalledTimes(2);
    expect(apiMocks.watchStop).toHaveBeenCalledWith('c1', 't1');
    expect(apiMocks.watchStop).toHaveBeenCalledWith('c1', 't2');
  });

  it('ended tasks are not counted and show only behind "Show ended"', async () => {
    apiMocks.watchList.mockResolvedValue({
      tasks: [
        task({ taskId: 't1' }),
        task({ taskId: 't2', status: 'exited', description: 'done one' }),
      ],
    });
    setLiveCount(2);
    const r = renderRN(<Harness />);
    await tick();
    expect(hasText(findHost(r.root, byTestId('status-running')), '1')).toBe(true);
    openSheet(r);
    expect(findAllHost(r.root, byTestId('status-task'))).toHaveLength(1);
    actSync(() => findHost(r.root, byTestId('status-show-ended')).props.onPress());
    const rows = findAllHost(r.root, byTestId('status-task'));
    expect(rows).toHaveLength(2);
    expect(queryHost(rows[1]!, byTestId('status-task-stop'))).toBeNull();
  });

  it('disappears once the live count drops to 0', async () => {
    apiMocks.watchList.mockResolvedValue({ tasks: [task()] });
    setLiveCount(1);
    const r = renderRN(<Harness />);
    await tick();
    expect(queryHost(r.root, byTestId('status-line'))).not.toBeNull();
    await act(async () => {
      setLiveCount(0);
    });
    expect(queryHost(r.root, byTestId('status-line'))).toBeNull();
  });
});

describe('stray processes', () => {
  const running: StrayProcessRow = {
    pid: 4321,
    command: 'node long-run.js --flag',
    startedAt: Date.now() - 20 * 60_000,
    running: true,
  };
  const ended: StrayProcessRow = {
    pid: 99,
    command: 'sleep 5',
    startedAt: Date.now() - 60_000,
    running: false,
    endedAt: Date.now() - 30_000,
  };

  it('lists a running process with its command and elapsed time', async () => {
    apiMocks.strayProcesses.mockResolvedValue({ processes: [running] });
    const r = renderRN(<Harness />);
    await tick();
    openSheet(r);
    const row = findHost(r.root, byTestId('status-stray'));
    expect(hasText(row, running.command)).toBe(true);
    expect(textOf(row)).toMatch(/20m/);
  });

  it('stopping calls the host for that pid and redraws from the answer', async () => {
    apiMocks.strayProcesses.mockResolvedValue({ processes: [running] });
    apiMocks.strayProcessStop.mockResolvedValue({
      stopped: true,
      processes: [{ ...running, running: false, endedAt: Date.now() }],
    });
    const r = renderRN(<Harness />);
    await tick();
    openSheet(r);
    await act(async () => {
      findHost(r.root, byTestId('status-stray-stop')).props.onPress();
      await Promise.resolve();
    });
    expect(apiMocks.strayProcessStop).toHaveBeenCalledWith('c1', 4321);
    expect(queryHost(r.root, byTestId('status-stray-stop'))).toBeNull();
  });

  it('keeps ended ones behind "Show ended"', async () => {
    apiMocks.strayProcesses.mockResolvedValue({ processes: [running, ended] });
    const r = renderRN(<Harness />);
    await tick();
    openSheet(r);
    expect(findAllHost(r.root, byTestId('status-stray'))).toHaveLength(1);
    actSync(() => findHost(r.root, byTestId('status-show-ended')).props.onPress());
    expect(findAllHost(r.root, byTestId('status-stray'))).toHaveLength(2);
  });

  it('shows nothing on a host that cannot detect them (501)', async () => {
    apiMocks.strayProcesses.mockRejectedValue(Object.assign(new Error('x'), { status: 501 }));
    const r = renderRN(<Harness />);
    await tick();
    expect(queryHost(r.root, byTestId('status-line'))).toBeNull();
    expect(queryHost(r.root, byTestId('status-strays-error'))).toBeNull();
  });

  it('shows any other failure as a broken line rather than an empty list', async () => {
    apiMocks.strayProcesses.mockRejectedValue(
      Object.assign(new Error('daemon_timeout'), { status: 504 }),
    );
    const r = renderRN(<Harness />);
    await tick();
    expect(hasText(findHost(r.root, byTestId('status-strays-error')), 'daemon_timeout')).toBe(true);
  });

  it("adds no second message while the chat's host is away: the host-away status already says it", async () => {
    apiMocks.strayProcesses.mockRejectedValue(
      Object.assign(new Error('daemon_timeout'), { status: 504 }),
    );
    useChatStore.setState((s) => ({
      chats: {
        ...s.chats,
        c1: {
          ...s.chats['c1']!,
          chatStatus: {
            state: 'host_offline',
            away: 'offline',
            awaySince: 1,
            hostName: 'Mac',
            since: 1,
          },
        },
      },
    }));
    const r = renderRN(<Harness />);
    await tick();
    expect(queryHost(r.root, byTestId('status-strays-error'))).toBeNull();
  });
});

describe('job ticks', () => {
  const NOW = 1_800_000_000_000;
  const job = {
    jobId: 'j1',
    name: 'Resume Cadence Delivery',
    trigger: 'cron' as const,
    schedule: '*/5 * * * *',
    nextFireAt: NOW + 134_000,
    periodMs: 300_000,
  };

  it('a scheduled job is a running row with its cadence and a live countdown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    apiMocks.chatJobTicks.mockResolvedValue({ jobs: [job] });
    const r = renderRN(<Harness chatId="c5" />);
    seed('c5');
    await act(async () => {
      await Promise.resolve();
    });
    expect(hasText(findHost(r.root, byTestId('status-running')), '1')).toBe(true);
    openSheet(r);
    const row = findHost(r.root, byTestId('status-job-tick'));
    expect(hasText(row, 'Resume Cadence Delivery')).toBe(true);
    expect(hasText(row, 'job · every 5m')).toBe(true);
    expect(hasText(row, 'next 2m 14s')).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(4_000);
    });
    expect(hasText(findHost(r.root, byTestId('status-job-tick')), 'next 2m 10s')).toBe(true);
  });

  it('renders nothing when no job targets the chat', async () => {
    const r = renderRN(<Harness chatId="c6" />);
    await tick();
    expect(queryHost(r.root, byTestId('status-line'))).toBeNull();
  });

  it('says so when the jobs cannot be loaded', async () => {
    apiMocks.chatJobTicks.mockRejectedValue(new Error('boom'));
    const r = renderRN(<Harness chatId="c7" />);
    await tick();
    expect(hasText(findHost(r.root, byTestId('status-jobs-error')), 'boom')).toBe(true);
  });
});

describe('the agent’s browser', () => {
  const status = (over: Record<string, unknown> = {}) =>
    ({
      type: 'patch.browser_view.status',
      chatId: 'c1',
      active: true,
      action: 'Clicking',
      tabs: [{ tabId: 't1', url: 'https://www.gwr.com/a?x=1', handedOff: false }],
      ...over,
    }) as never;
  const waiting = {
    type: 'patch.browser_handoff.state' as const,
    chatId: 'c1',
    handoffId: 'h1',
    tabId: 't1',
    status: 'waiting' as const,
    reason: 'Sign in to Example',
    startedAt: 1,
  };

  it('is a running row saying what it is for and for how long; Stop tells the host', async () => {
    useChatStore.setState((s) => ({
      timelines: {
        ...s.timelines,
        c1: [
          { kind: 'tool_call', tool: 'mcp__patch__patch_browser_open', callId: 'k', seq: 1 },
        ] as never,
      },
      toolRunSummaries: {
        ...s.toolRunSummaries,
        c1: { k: { callIds: ['k'], summary: 'Comparing Saturday trains…', live: true } },
      },
    }));
    act(() =>
      useBrowserHandoffStore.getState().applyStatus(status({ since: Date.now() - 61_000 })),
    );
    const r = renderRN(<Harness />);
    expect(hasText(findHost(r.root, byTestId('status-running')), '1')).toBe(true);
    openSheet(r);
    const row = findHost(r.root, byTestId('status-browser'));
    expect(hasText(row, 'Comparing Saturday trains')).toBe(true);
    expect(hasText(row, 'browser')).toBe(true);
    expect(textOf(row)).toMatch(/1m 0\ds/);
    // Stop lives with the live card, which a tap brings up.
    actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
    expect(useBrowserHandoffStore.getState().views.c1).toBe('card');
    act(() => findHost(r.root, byTestId('status-browser-stop')).props.onPress());
    expect(ws.safeSend).toHaveBeenCalledWith({ type: 'patch.browser_view.stop', chatId: 'c1' });
    // Tapping again hides the card.
    actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
    expect(useBrowserHandoffStore.getState().views.c1).toBeUndefined();
  });

  it('the live card is reachable from the row', () => {
    act(() => useBrowserHandoffStore.getState().applyStatus(status()));
    const r = renderRN(<Harness />);
    openSheet(r);
    expect(queryHost(r.root, byTestId('browser-handoff'))).toBeNull();
    actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
    expect(queryHost(r.root, byTestId('browser-handoff'))).not.toBeNull();
  });

  it('goes when nothing is open any more', () => {
    act(() => useBrowserHandoffStore.getState().applyStatus(status()));
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('status-line'))).not.toBeNull();
    act(() => useBrowserHandoffStore.getState().applyStatus(status({ active: false, tabs: [] })));
    expect(queryHost(r.root, byTestId('status-line'))).toBeNull();
  });

  it('when the agent needs the user it is a full-width line that opens the browser', () => {
    act(() => {
      useBrowserHandoffStore.getState().applyStatus(status());
      useBrowserHandoffStore.getState().applyState(waiting);
    });
    const r = renderRN(<Harness />);
    const line = findHost(r.root, byTestId('browser-status'));
    expect(hasText(line, 'Sign in to Example')).toBe(true);
    expect(queryHost(r.root, byTestId('status-line'))).toBeNull();
    actSync(() => findHost(r.root, byTestId('browser-status-action')).props.onPress());
    expect(useBrowserHandoffStore.getState().views.c1).toBe('open');
  });
});
