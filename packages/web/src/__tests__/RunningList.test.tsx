// The running list: one live item is one row, two or more fold into one
// "Running" row, and everything it shows is what `chat.running` last said.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RunningList } from '../components/running/RunningList.js';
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

function renderList(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunningList chatId="c1" />
    </QueryClientProvider>,
  );
}

describe('RunningList', () => {
  const send = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    useChatStore.getState()._reset();
    window.localStorage.clear();
    useUiStore.setState({ runningListOpen: false, runningListShowEnded: false });
    send.mockClear();
    setActiveWs({ send } as never);
  });
  afterEach(() => {
    cleanup();
    setActiveWs(null);
    vi.useRealTimers();
  });

  it('draws nothing when nothing is running, ended items alone included', () => {
    renderList();
    expect(screen.queryByTestId('running-list')).toBeNull();
    publish([ended(agent('a', 'old'))]);
    expect(screen.queryByTestId('running-list')).toBeNull();
  });

  it('draws one row for one live item, labelled by kind', () => {
    renderList();
    publish([agent('a', 'draft the email', { lastActivityAt: NOW - 120_000 })]);
    const row = screen.getByTestId('running-item');
    expect(row.textContent).toContain('Agent');
    expect(row.textContent).toContain('draft the email');
    expect(row.textContent).toContain('active 2m ago · 1m 00s');
    expect(screen.queryByTestId('running-toggle')).toBeNull();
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

  it('folds two or more live items into one Running row with counts and the first labels', () => {
    renderList();
    publish([
      agent('a', 'one'),
      agent('b', 'two'),
      watch('w', 'three'),
      proc('p', 'four'),
      agent('c', 'five'),
    ]);
    expect(screen.queryAllByTestId('running-item')).toHaveLength(0);
    expect(screen.getByTestId('running-count').textContent).toBe('5');
    expect(screen.getByTestId('running-summary').textContent).toBe(
      '3 agents, 1 task, 1 process · one, two, three…',
    );
  });

  it('keeps 40 agents as one folded row, and opens to one row each', () => {
    renderList();
    publish(Array.from({ length: 40 }, (_, i) => agent(`a${i}`, `agent ${i}`)));
    expect(screen.getByTestId('running-list').children).toHaveLength(1);
    fireEvent.click(screen.getByTestId('running-toggle'));
    expect(screen.getAllByTestId('running-item')).toHaveLength(40);
    expect(useUiStore.getState().runningListOpen).toBe(true);
  });

  it('lists ended items struck through only when asked, with when they ended', () => {
    renderList();
    publish([
      agent('a', 'one'),
      agent('b', 'two'),
      ended(agent('c', 'old')),
      ended(watch('w', 'ci'), 'failed'),
    ]);
    fireEvent.click(screen.getByTestId('running-toggle'));
    expect(screen.getAllByTestId('running-item')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('running-show-ended'));
    const rows = screen.getAllByTestId('running-item');
    expect(rows).toHaveLength(4);
    expect(rows[2]!.getAttribute('data-ended')).toBe('true');
    expect(rows[2]!.textContent).toMatch(/done \d\d:\d\d/);
    expect(rows[3]!.textContent).toMatch(/failed \d\d:\d\d/);
    expect(screen.getByTestId('running-show-ended').textContent).toBe('hide ended');
  });

  it('keeps ended items reachable beside a single live item', () => {
    renderList();
    publish([agent('a', 'live'), ended(agent('b', 'old'))]);
    expect(screen.getAllByTestId('running-item')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('running-show-ended'));
    const rows = screen.getAllByTestId('running-item');
    expect(rows).toHaveLength(2);
    expect(rows[1]!.getAttribute('data-ended')).toBe('true');
  });

  it('replaces the list on every update rather than merging', () => {
    renderList();
    publish([agent('a', 'one'), agent('b', 'two')]);
    publish([agent('b', 'two')]);
    expect(screen.getAllByTestId('running-item')).toHaveLength(1);
    publish([]);
    expect(screen.queryByTestId('running-list')).toBeNull();
  });

  it('stops an item through chat.running_stop', () => {
    renderList();
    publish([agent('a', 'one')]);
    fireEvent.click(screen.getByTestId('running-stop'));
    expect(send).toHaveBeenCalledWith({ type: 'chat.running_stop', chatId: 'c1', itemId: 'a' });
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
    renderList();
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
    expect(screen.getByTestId('running-list').textContent).toContain('1m 05s');
  });
});
