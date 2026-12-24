// The Running tier (spec/15 § Chat detail → Status): the host's running list (watches, processes), job
// ticks, the agent's browser and its use of the host's screen, each reported as a running item, counted on a chip of its kind.
// (Delegate agents are covered in chatDetail.delegate.test.tsx.)

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { errorCopy, type RunningItem } from '@patch/wire';
import { useUiStore } from '../src/stores/uiStore';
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
import { useChatStore, useBrowserHandoffStore, usePresenceStore } from '@patch/client';
import { useBrowserViewStore } from '../src/stores/browserViewStore';
import { routerMock } from './stubs/expo-router';
import { openRow, openSheet } from './testUtils/status';
import { mockClientApi } from './testUtils/mockClientApi';

const ws = vi.hoisted(() => ({ safeSend: vi.fn(), send: vi.fn() }));
vi.mock('../src/api/ws', () => ({ getWs: () => ws }));

const apiMocks = vi.hoisted(() => ({
  watchOutput: vi.fn(async () => ({ output: '' })),
  chatJobTicks: vi.fn(async () => ({ jobs: [] as unknown[] })),
  getChatArtifacts: vi.fn(async () => ({ artifacts: [] })),
  stopComputerUse: vi.fn(async () => ({ hostId: 'd1', active: false, tabs: 0 })),
}));
mockClientApi(apiMocks);

const { ChatStatus } = await import('../src/components/chat/status/ChatStatus');
const { useChatStatus } = await import('../src/components/chat/status/useChatStatus');

function Harness({ chatId = 'c1' }: { chatId?: string }): React.ReactElement {
  const row = useChatStore((s) => s.chats[chatId]);
  const status = useChatStatus(chatId, row, () => {});
  return <ChatStatus chatId={chatId} status={status} />;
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

function setRunning(
  items: RunningItem[],
  problems?: Array<{ kind: 'process'; message: string }>,
): void {
  act(() => {
    useChatStore.getState().applyEvent({ type: 'chat.running', chatId: 'c1', items, problems });
  });
}

type Watch = Extract<RunningItem, { kind: 'watch' }>;
type Proc = Extract<RunningItem, { kind: 'process' }>;

const watch = (over: Partial<Watch> = {}): Watch => ({
  kind: 'watch',
  id: 't1',
  label: 'Build web package to compile CSS',
  command: 'pnpm --filter @patch/web build',
  outputFile: '/data/chats/c1/watch/t1.output',
  status: 'running',
  startedAt: 0,
  canStop: true,
  ...over,
});

const proc = (over: Partial<Proc> = {}): Proc => ({
  kind: 'process',
  id: '4321:77',
  pid: 4321,
  label: 'node long-run.js --flag',
  command: 'node long-run.js --flag',
  status: 'running',
  startedAt: Date.now() - 20 * 60_000,
  canStop: true,
  ...over,
});

const backgroundCount = (r: ReactTestRenderer): string =>
  textOf(findHost(r.root, byTestId('status-chip-background')));

const tick = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  useChatStore.getState()._reset();
  useBrowserHandoffStore.getState().reset();
  useBrowserViewStore.setState({ views: {} });
  routerMock.push.mockClear();
  ws.safeSend.mockReset();
  for (const m of Object.values(apiMocks)) m.mockClear();
  apiMocks.watchOutput.mockResolvedValue({ output: '' });
  apiMocks.chatJobTicks.mockResolvedValue({ jobs: [] });
  seed();
});
afterEach(() => {
  vi.useRealTimers();
});
import { takeTerminalCommand } from '../src/lib/hostTerminal';

describe('the running list', () => {
  it('nothing renders when nothing runs', async () => {
    const r = renderRN(<Harness />);
    await tick();
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });

  it('a watch is a command row with its clock; the clock ticks without any new list', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const r = renderRN(<Harness />);
    setRunning([watch({ startedAt: 1_800_000_000_000 - 3_000 })]);
    expect(backgroundCount(r)).toBe('1');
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

  it('a new list replaces the old one', () => {
    const r = renderRN(<Harness />);
    setRunning([watch({ id: 'a' }), watch({ id: 'b' })]);
    expect(backgroundCount(r)).toBe('2');
    setRunning([watch({ id: 'b' })]);
    expect(backgroundCount(r)).toBe('1');
    setRunning([]);
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });

  it('expanding a watch shows the command and log; Terminal tails its output file', async () => {
    apiMocks.watchOutput.mockResolvedValue({ output: 'compiling\nlinking' });
    const r = renderRN(<Harness />);
    setRunning([watch()]);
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
        run: expect.any(String),
      },
    });
    const [route] = routerMock.push.mock.lastCall as [{ params: { run: string } }];
    expect(takeTerminalCommand(route.params.run, 'd1', 'foo')).toBe(
      "tail -n 200 -f '/data/chats/c1/watch/t1.output'",
    );
  });

  it('says so when the log cannot be loaded', async () => {
    apiMocks.watchOutput.mockRejectedValue(new Error('daemon_timeout'));
    const r = renderRN(<Harness />);
    setRunning([watch()]);
    openRow(r, 'status-task');
    await tick();
    expect(textOf(findHost(r.root, byTestId('background-task-modal-log-error')))).toContain(
      'daemon_timeout',
    );
  });

  it('Stop asks the host to stop that item, whatever its kind', () => {
    const r = renderRN(<Harness />);
    setRunning([watch(), proc()]);
    openRow(r, 'status-task');
    actSync(() => findHost(r.root, byTestId('status-task-stop')).props.onPress());
    expect(ws.safeSend).toHaveBeenCalledWith({
      type: 'chat.running_stop',
      chatId: 'c1',
      itemId: 't1',
    });
    actSync(() => findHost(r.root, byTestId('status-stray-stop')).props.onPress());
    expect(ws.safeSend).toHaveBeenCalledWith({
      type: 'chat.running_stop',
      chatId: 'c1',
      itemId: '4321:77',
    });
  });

  it('Stop all appears only with two or more stoppable, and stops each', () => {
    const one = renderRN(<Harness />);
    setRunning([watch({ id: 't1' })]);
    openSheet(one);
    expect(queryHost(one.root, byTestId('status-stop-all'))).toBeNull();
    one.unmount();

    const r = renderRN(<Harness />);
    setRunning([
      watch({ id: 't1' }),
      watch({ id: 't2' }),
      watch({ id: 't3', status: 'done', canStop: false, endedAt: 5 }),
    ]);
    openSheet(r);
    actSync(() => findHost(r.root, byTestId('status-stop-all')).props.onPress());
    expect(ws.safeSend).toHaveBeenCalledTimes(2);
  });

  it('ended items are not counted and show only behind "Show ended"', () => {
    const r = renderRN(<Harness />);
    setRunning([
      watch({ id: 't1' }),
      watch({ id: 't2', status: 'done', canStop: false, endedAt: 9, label: 'done one' }),
      proc({ id: '9:1', status: 'stopped', canStop: false, endedAt: 9 }),
    ]);
    expect(backgroundCount(r)).toBe('1');
    openSheet(r);
    expect(findAllHost(r.root, byTestId('status-task'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('status-stray'))).toHaveLength(0);
    actSync(() => findHost(r.root, byTestId('status-show-ended')).props.onPress());
    const rows = findAllHost(r.root, byTestId('status-task'));
    expect(rows).toHaveLength(2);
    expect(queryHost(rows[1]!, byTestId('status-task-stop'))).toBeNull();
    expect(findAllHost(r.root, byTestId('status-stray'))).toHaveLength(1);
  });

  it('lists a process by its command with elapsed time', () => {
    const r = renderRN(<Harness />);
    setRunning([proc()]);
    openSheet(r);
    const row = findHost(r.root, byTestId('status-stray'));
    expect(hasText(row, 'node long-run.js --flag')).toBe(true);
    expect(textOf(row)).toMatch(/20m/);
  });

  it('a problem is a broken line, not an empty list', () => {
    const r = renderRN(<Harness />);
    setRunning([], [{ kind: 'process', message: 'daemon_timeout' }]);
    expect(hasText(findHost(r.root, byTestId('status-strays-error')), 'daemon_timeout')).toBe(true);
  });

  it('a thousand items is one list: the sheet shows the live ones and counts them', () => {
    const r = renderRN(<Harness />);
    setRunning(Array.from({ length: 1000 }, (_, i) => proc({ id: `${i}:1`, pid: i + 1 })));
    expect(backgroundCount(r)).toBe('1000');
  });
});

describe('the background count', () => {
  it('counts every kind of live thing together, not one chip per kind', async () => {
    apiMocks.chatJobTicks.mockResolvedValue({
      jobs: [
        {
          jobId: 'j1',
          name: 'Resume',
          trigger: 'cron' as const,
          schedule: '*/5 * * * *',
          nextFireAt: 1,
          periodMs: 300_000,
        },
      ],
    });
    const r = renderRN(<Harness />);
    setRunning([watch()]);
    await tick();
    expect(backgroundCount(r)).toBe('2');
    expect(
      findAllHost(r.root, (i) => String(i.props.testID ?? '').startsWith('status-chip-')),
    ).toHaveLength(1);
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
    expect(backgroundCount(r)).toBe('1');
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
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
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
    expect(backgroundCount(r)).toBe('1');
    openSheet(r);
    const row = findHost(r.root, byTestId('status-browser'));
    expect(hasText(row, 'Comparing Saturday trains')).toBe(true);
    expect(hasText(row, 'browser')).toBe(true);
    expect(textOf(row)).toMatch(/1m 0\ds/);
    // Stop lives with the live card, which a tap brings up.
    actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
    expect(useBrowserViewStore.getState().views.c1).toBe('card');
    act(() => findHost(r.root, byTestId('status-browser-stop')).props.onPress());
    expect(ws.safeSend).toHaveBeenCalledWith({ type: 'patch.browser_view.stop', chatId: 'c1' });
    // Tapping again hides the card.
    actSync(() => findHost(r.root, byTestId('status-browser-open')).props.onPress());
    expect(useBrowserViewStore.getState().views.c1).toBeUndefined();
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
    expect(queryHost(r.root, byTestId('status-strip'))).not.toBeNull();
    act(() => useBrowserHandoffStore.getState().applyStatus(status({ active: false, tabs: [] })));
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });

  it('when the agent needs the user there is no status line: the sign-in card in the transcript is the prompt', () => {
    act(() => {
      useBrowserHandoffStore.getState().applyStatus(status());
      useBrowserHandoffStore.getState().applyState(waiting);
    });
    const r = renderRN(<Harness />);
    expect(queryHost(r.root, byTestId('browser-status'))).toBeNull();
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });
});

describe('screen control', () => {
  const session = (over: Record<string, unknown> | null | undefined): void =>
    act(() => {
      usePresenceStore.setState({ hosts: { d1: { online: true } } } as never);
      useChatStore.setState((s) => ({
        chats: { ...s.chats, c1: { ...s.chats.c1!, screen: over } as never },
      }));
    });
  const press = (r: ReturnType<typeof renderRN>, id: string): void =>
    act(() => findHost(r.root, byTestId(id)).props.onPress());
  const drive = (action: string) => ({ type: 'patch.screen_control.drive', chatId: 'c1', action });
  const agent = { driver: 'agent', since: Date.now() - 5_000, action: 'Clicking' };

  it('shows the agent driving with its last action, Take over and Stop', () => {
    const r = renderRN(<Harness />);
    session(agent);
    expect(backgroundCount(r)).toBe('1');
    openSheet(r);
    const row = findHost(r.root, byTestId('status-screen'));
    expect(hasText(row, 'Clicking')).toBe(true);
    press(r, 'status-screen-take-over');
    expect(ws.send).toHaveBeenCalledWith(drive('take-over'));
  });

  it("Stop ends this chat's session, never the host-wide stop", () => {
    const r = renderRN(<Harness />);
    session(agent);
    openSheet(r);
    press(r, 'status-screen-stop');
    expect(ws.send).toHaveBeenCalledWith(drive('stop'));
    expect(apiMocks.stopComputerUse).not.toHaveBeenCalled();
  });

  it('a Stop pressed with no link says it was not sent', () => {
    useUiStore.setState({ errors: [] });
    ws.send.mockImplementationOnce(() => {
      throw new Error('not connected');
    });
    const r = renderRN(<Harness />);
    session(agent);
    openSheet(r);
    press(r, 'status-screen-stop');
    expect(useUiStore.getState().errors).toMatchObject([
      { message: errorCopy.title('notConnected').text },
    ]);
  });

  it('after a take over says You have control and offers Hand back', () => {
    const r = renderRN(<Harness />);
    session({ ...agent, driver: 'user' });
    openSheet(r);
    const row = findHost(r.root, byTestId('status-screen'));
    expect(hasText(row, 'You have control')).toBe(true);
    expect(hasText(row, 'agent paused')).toBe(true);
    expect(queryHost(r.root, byTestId('status-screen-take-over'))).toBeNull();
    press(r, 'status-screen-hand-back');
    expect(ws.send).toHaveBeenCalledWith(drive('hand-back'));
  });

  it('says Waiting for you while a permission is awaited', () => {
    const r = renderRN(<Harness />);
    session({
      ...agent,
      waitingFor: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
    });
    openSheet(r);
    expect(hasText(findHost(r.root, byTestId('status-screen')), 'Waiting for you')).toBe(true);
  });

  it.each([
    ['no session', null],
    ['a host too old to say', undefined],
  ])('has no row with %s', (_name, value) => {
    const r = renderRN(<Harness />);
    session(value);
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });

  it('has no row while the host is offline', () => {
    const r = renderRN(<Harness />);
    session(agent);
    act(() => usePresenceStore.setState({ hosts: { d1: { online: false } } } as never));
    expect(queryHost(r.root, byTestId('status-strip'))).toBeNull();
  });
});
