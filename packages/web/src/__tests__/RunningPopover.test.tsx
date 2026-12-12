// The agents popover: one row per running item, and everything it shows is what
// `chat.running` last said.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RunningPopover, type RunningScope } from '../components/chips/RunningPopover.js';
import { RunningProblemsBanner } from '../components/RunningProblemsBanner.js';
import { useBrowserHandoffStore } from '../stores/browserHandoffStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { useTerminalStore } from '../stores/terminalStore.js';
import { setActiveWs } from '../api/ws.js';

vi.mock('../api/rest.js', () => ({
  api: {
    getDelegateHistory: vi.fn(async () => ({ events: [{ seq: 0, role: 'user', content: 'hi' }] })),
    watchCheckIn: vi.fn(async () => ({ updated: true })),
  },
}));

const NOW = 1_800_000_000_000;

type Item = Record<string, unknown>;
const base = { startedAt: NOW - 60_000, canStop: true };
const agent = (id: string, label: string, extra: Item = {}): Item => ({
  ...base,
  kind: 'agent',
  id,
  label,
  status: 'running',
  ...extra,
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

function renderList(scope: RunningScope = null): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunningPopover chatId="c1" scope={scope} />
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
    publish([agent('a', 'draft the email', { lastActivityAt: NOW - 120_000 }), agent('b', 'two')]);
    const row = screen.getAllByTestId('running-item')[0]!;
    expect(row.textContent).not.toContain('Agent');
    expect(row.textContent).toContain('draft the email');
    expect(row.textContent).toContain('active 2m ago · 1m 00s');
    publish([agent('a', 'draft the email'), watch('w', 'build')]);
    expect(screen.getAllByTestId('running-item')[0]!.textContent).toContain('Agent');
    expect(screen.getAllByTestId('running-item')[1]!.textContent).toContain('Task');
  });

  it("lists the in-chat browser beside the host's items, naming the kind once they mix", () => {
    renderList();
    publish([agent('a', 'one')]);
    act(() => {
      useBrowserHandoffStore.setState({
        status: { c1: { active: true, action: null, tabs: [], since: NOW } as never },
      });
    });
    expect(screen.getByTestId('browser-row').textContent).toContain('Browser');
    expect(screen.getByTestId('running-item').textContent).toContain('Agent');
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

  it('says which state an agent is parked in', () => {
    renderList();
    publish([agent('a', 'x', { status: 'awaiting-permission' })]);
    expect(screen.getByTestId('running-item').textContent).toContain('awaiting permission');
    publish([agent('a', 'x', { status: 'paused' })]);
    expect(screen.getByTestId('running-item').textContent).toContain('paused');
  });

  it('pages 100 agents: the first 50, then more on request', () => {
    renderList();
    publish(Array.from({ length: 100 }, (_, i) => agent(`a${i}`, `agent ${i}`)));
    expect(screen.getAllByTestId('running-item')).toHaveLength(50);
    fireEvent.click(screen.getByTestId('popover-show-more'));
    expect(screen.getAllByTestId('running-item')).toHaveLength(100);
    expect(screen.queryByTestId('popover-show-more')).toBeNull();
  });

  it('lists ended items struck through only when asked, with when they ended', () => {
    renderList();
    publish([
      agent('a', 'one'),
      agent('b', 'two'),
      ended(agent('c', 'old')),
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
    publish([agent('a', 'one'), agent('b', 'two')]);
    publish([agent('b', 'two')]);
    expect(screen.getAllByTestId('running-item')).toHaveLength(1);
    publish([]);
    expect(screen.queryByTestId('running-item')).toBeNull();
  });

  it('stops an item through chat.running_stop', () => {
    renderList();
    publish([agent('a', 'one')]);
    fireEvent.click(screen.getByTestId('running-stop'));
    expect(send).toHaveBeenCalledWith({ type: 'chat.running_stop', chatId: 'c1', itemId: 'a' });
  });

  it('stops everything stoppable at once', () => {
    renderList();
    publish([agent('a', 'one'), agent('b', 'two'), agent('c', 'three', { canStop: false })]);
    fireEvent.click(screen.getByTestId('running-stop-all'));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith({ type: 'chat.running_stop', chatId: 'c1', itemId: 'b' });
  });

  it('offers no stop on an item the host says cannot be stopped', () => {
    renderList();
    publish([agent('a', 'one', { canStop: false })]);
    expect(screen.queryByTestId('running-stop')).toBeNull();
  });

  it('opens an agent transcript inline when its row is clicked', async () => {
    renderList();
    publish([agent('a', 'one')]);
    await act(async () => {
      fireEvent.click(screen.getByTestId('running-item'));
    });
    expect(screen.getByTestId('delegate-transcript-stream')).toBeTruthy();
  });

  it('tails a watch in the terminal when its row is clicked', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, experimentalTerminal: true },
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

  it('says what failed rather than showing an empty list', () => {
    render(<RunningProblemsBanner chatId="c1" />);
    publish([], [{ kind: 'process', message: 'ps timed out' }]);
    expect(screen.getByTestId('running-problem').textContent).toContain(
      "Can't list background processes: ps timed out",
    );
  });

  it('ticks one clock for the whole list', () => {
    renderList();
    publish([agent('a', 'one'), agent('b', 'two')]);
    const intervals = vi.getTimerCount();
    publish(Array.from({ length: 30 }, (_, i) => agent(`a${i}`, `agent ${i}`)));
    expect(vi.getTimerCount()).toBe(intervals);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.getAllByTestId('running-entry')[0]!.textContent).toContain('1m 05s');
  });

  describe('scoped to one thing or one kind', () => {
    const mixed = (): Item[] => [
      agent('a1', 'one'),
      agent('a2', 'two'),
      watch('w1', 'build'),
      proc('p1', 'node'),
    ];

    it('lists only the kind it is scoped to', () => {
      renderList({ kind: 'agent' });
      publish(mixed());
      expect(screen.getAllByTestId('running-item')).toHaveLength(2);
    });

    it('lists only the one item it is scoped to, with no list-wide controls', () => {
      renderList({ kind: 'watch', itemId: 'w1' });
      publish(mixed());
      expect(screen.getAllByTestId('running-item')).toHaveLength(1);
      expect(screen.queryByTestId('running-stop-all')).toBeNull();
    });

    it('opens a scoped agent with its transcript showing', async () => {
      renderList({ kind: 'agent', itemId: 'a2' });
      await act(async () => {
        publish(mixed());
      });
      expect(screen.getAllByTestId('running-item')).toHaveLength(1);
      expect(screen.getByTestId('delegate-transcript-stream')).toBeTruthy();
    });

    it('stops a scoped watch', () => {
      renderList({ kind: 'watch', itemId: 'w1' });
      publish(mixed());
      fireEvent.click(screen.getByTestId('running-stop'));
      expect(send).toHaveBeenCalledWith({ type: 'chat.running_stop', chatId: 'c1', itemId: 'w1' });
    });
  });
});
