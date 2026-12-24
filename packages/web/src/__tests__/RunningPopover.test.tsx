// The agents popover: one row per running item, and everything it shows is what
// `chat.running` last said.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RunningPopover } from '../components/chips/RunningPopover.js';
import { RunningProblemsBanner } from '../components/RunningProblemsBanner.js';
import { useBrowserHandoffStore, useChatStore, usePreferencesStore } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { useTerminalStore } from '../stores/terminalStore.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: {
    watchCheckIn: vi.fn(async () => ({ updated: true })),
  },
}));

const NOW = 1_800_000_000_000;

type Item = Record<string, unknown>;
const base = { startedAt: NOW - 60_000, canStop: true };
const task = (id: string, label: string, extra: Item = {}): Item => ({
  ...base,
  kind: 'process',
  id,
  label,
  status: 'running',
  command: label,
  pid: 7,
  ...extra,
});
const agent = (id: string, label: string): Item => ({
  ...base,
  kind: 'agent',
  id,
  label,
  status: 'running',
});
const watch = (id: string, label: string, extra: Item = {}): Item => ({
  ...base,
  kind: 'watch',
  id,
  label,
  status: 'running',
  command: label,
  outputFile: `/w/${id}.out`,
  ...extra,
});
const proc = (id: string, label: string): Item => ({
  ...base,
  kind: 'process',
  id,
  label,
  status: 'running',
  command: label,
  pid: 7,
});
const ended = (item: Item, status = 'done'): Item => ({
  ...item,
  status,
  canStop: false,
  endedAt: NOW - 10_000,
});

function publish(items: Item[], problems?: Item[]): void {
  act(() => {
    useChatStore.getState().applyEvent({
      type: 'chat.running',
      chatId: 'c1',
      items,
      ...(problems ? { problems } : {}),
    } as never);
  });
}

function renderList(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunningPopover chatId="c1" />
    </QueryClientProvider>,
  );
}

describe('RunningPopover', () => {
  const send = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    useChatStore.getState()._reset();
    window.localStorage.clear();
    useUiStore.setState({ runningListShowEnded: false });
    send.mockClear();
    setActiveWs({ send } as never);
  });
  afterEach(() => {
    cleanup();
    setActiveWs(null);
    vi.useRealTimers();
  });

  it('names the kind only when the list mixes kinds', () => {
    renderList();
    publish([task('a', 'draft the email'), task('b', 'two')]);
    const row = screen.getAllByTestId('running-item')[0]!;
    expect(row.textContent).not.toContain('Process');
    expect(row.textContent).toContain('draft the email');
    expect(row.textContent).toContain('1m 00s');
    publish([task('a', 'draft the email'), watch('w', 'build')]);
    expect(screen.getAllByTestId('running-item')[0]!.textContent).toContain('Process');
    expect(screen.getAllByTestId('running-item')[1]!.textContent).toContain('Task');
  });

  it("lists the in-chat browser beside the host's items, naming the kind once they mix", () => {
    renderList();
    publish([task('a', 'one')]);
    act(() => {
      useBrowserHandoffStore.setState({
        status: { c1: { active: true, action: null, tabs: [], since: NOW } as never },
      });
    });
    expect(screen.getByTestId('browser-row').textContent).toContain('Browser');
    expect(screen.getByTestId('running-item').textContent).toContain('Process');
    act(() => useBrowserHandoffStore.getState().reset());
  });

  it('shows a watch with its last output and next check-in, and a process with elapsed time', () => {
    renderList();
    publish([watch('w', 'build', { detail: 'compiling', nextCheckInAt: NOW + 600_000 })]);
    expect(screen.getByTestId('running-detail').textContent).toBe('· compiling');
    expect(screen.getByTestId('running-checkin').textContent).toMatch(/^check-in \d\d:\d\d$/);
    publish([proc('p', 'nohup dev')]);
    expect(screen.getByTestId('running-item').textContent).toContain('1m 00s');
  });

  it('pages 100 agents: the first 50, then more on request', () => {
    renderList();
    publish(Array.from({ length: 100 }, (_, i) => task(`a${i}`, `agent ${i}`)));
    expect(screen.getAllByTestId('running-item')).toHaveLength(50);
    fireEvent.click(screen.getByTestId('popover-show-more'));
    expect(screen.getAllByTestId('running-item')).toHaveLength(100);
    expect(screen.queryByTestId('popover-show-more')).toBeNull();
  });

  it('lists ended items struck through only when asked, with when they ended', () => {
    renderList();
    publish([
      task('a', 'one'),
      task('b', 'two'),
      ended(task('c', 'old')),
      ended(watch('w', 'ci'), 'failed'),
    ]);
    expect(screen.getAllByTestId('running-item')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('running-show-ended'));
    const rows = screen.getAllByTestId('running-item');
    expect(rows).toHaveLength(4);
    expect(rows[2]!.getAttribute('data-ended')).toBe('true');
    expect(rows[2]!.textContent).toMatch(/done \d\d:\d\d/);
    expect(rows[3]!.textContent).toMatch(/failed \d\d:\d\d/);
    expect(screen.getByTestId('running-show-ended').textContent).toBe('Hide ended');
  });

  it('replaces the list on every update rather than merging', () => {
    renderList();
    publish([task('a', 'one'), task('b', 'two')]);
    publish([task('b', 'two')]);
    expect(screen.getAllByTestId('running-item')).toHaveLength(1);
    publish([]);
    expect(screen.queryByTestId('running-item')).toBeNull();
  });

  it('stops an item through chat.running_stop', () => {
    renderList();
    publish([task('a', 'one')]);
    fireEvent.click(screen.getByTestId('running-stop'));
    expect(send).toHaveBeenCalledWith({ type: 'chat.running_stop', chatId: 'c1', itemId: 'a' });
  });

  it('stops everything stoppable at once', () => {
    renderList();
    publish([task('a', 'one'), task('b', 'two'), task('c', 'three', { canStop: false })]);
    fireEvent.click(screen.getByTestId('running-stop-all'));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith({ type: 'chat.running_stop', chatId: 'c1', itemId: 'b' });
  });

  it('offers no stop on an item the host says cannot be stopped', () => {
    renderList();
    publish([task('a', 'one', { canStop: false })]);
    expect(screen.queryByTestId('running-stop')).toBeNull();
  });

  it('tails a watch in the terminal when its row is clicked', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTerminal: true },
    });
    renderList();
    publish([watch('w', 'build')]);
    fireEvent.click(screen.getByTestId('running-item'));
    expect(useTerminalStore.getState().pending?.['c1']?.text ?? '').toContain(
      "tail -n 200 -f '/w/w.out'",
    );
  });

  it('edits the check-in interval', async () => {
    const { api } = await import('../api/rest.js');
    renderList();
    publish([watch('w', 'build', { nextCheckInAt: NOW + 60_000, checkInSec: 1200 })]);
    fireEvent.click(screen.getByTestId('running-checkin'));
    const input = screen.getByTestId('running-checkin-input') as HTMLInputElement;
    expect(input.value).toBe('20');
    fireEvent.change(input, { target: { value: '5' } });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('running-checkin-form'));
    });
    expect(api.watchCheckIn).toHaveBeenCalledWith('c1', 'w', 300);
  });

  it('says so when the check-in cannot be changed, and keeps the form open', async () => {
    const { api } = await import('../api/rest.js');
    vi.mocked(api.watchCheckIn).mockRejectedValueOnce(new Error('refused'));
    useUiStore.setState({ errors: [] });
    renderList();
    publish([watch('w', 'build', { nextCheckInAt: NOW + 60_000, checkInSec: 1200 })]);
    fireEvent.click(screen.getByTestId('running-checkin'));
    await act(async () => {
      fireEvent.submit(screen.getByTestId('running-checkin-form'));
    });
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(screen.getByTestId('running-checkin-form')).toBeInTheDocument();
  });

  it('says what failed rather than showing an empty list', () => {
    render(<RunningProblemsBanner chatId="c1" />);
    publish([], [{ kind: 'process', message: 'ps timed out' }]);
    expect(screen.getByTestId('running-problem').textContent).toContain(
      "Can't list background processes: ps timed out",
    );
  });

  it('ticks one clock for the whole list', () => {
    renderList();
    publish([task('a', 'one'), task('b', 'two')]);
    const intervals = vi.getTimerCount();
    publish(Array.from({ length: 30 }, (_, i) => task(`a${i}`, `agent ${i}`)));
    expect(vi.getTimerCount()).toBe(intervals);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getAllByTestId('running-entry')[0]!.textContent).toContain('1m 05s');
  });

  it('leaves agents to the agent row', () => {
    renderList();
    publish([agent('a', 'one'), task('p', 'node')]);
    expect(screen.getAllByTestId('running-item')).toHaveLength(1);
  });
});
