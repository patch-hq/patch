// TimersBar — the timers Patch keeps, counted down from the server's clock and
// driven back through the shared timers request.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { Timer } from '@patch/wire';
import { TimersBar, clockLeft } from '../components/TimersBar.js';
import { useTimersStore } from '../stores/timersStore.js';
import { api } from '../api/rest.js';

vi.mock('../lib/alarmSound.js', () => ({ startAlarm: vi.fn(() => vi.fn()) }));
import { startAlarm } from '../lib/alarmSound.js';

const T0 = 1_700_000_000_000;
const timer = (over: Partial<Timer>): Timer => ({
  id: 'a1',
  label: 'pasta',
  kind: 'timer',
  endsAt: T0 + 90_000,
  totalMs: 600_000,
  state: 'running',
  ...over,
});

describe('TimersBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    useTimersStore.setState({ timers: [] });
    vi.mocked(startAlarm).mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('renders nothing with no timers', () => {
    const { container } = render(<TimersBar />);
    expect(container).toBeEmptyDOMElement();
  });

  it('counts down against the clock', () => {
    useTimersStore.setState({ timers: [timer({})] });
    render(<TimersBar />);
    expect(screen.getByTestId('timer-left')).toHaveTextContent('1:30');
    act(() => void vi.advanceTimersByTime(30_000));
    expect(screen.getByTestId('timer-left')).toHaveTextContent('1:00');
  });

  it('a paused timer holds its time and offers resume', () => {
    useTimersStore.setState({ timers: [timer({ state: 'paused', leftMs: 45_000 })] });
    render(<TimersBar />);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId('timer-left')).toHaveTextContent('0:45');
    const spy = vi.spyOn(api, 'timerAction').mockResolvedValue({ ok: true, message: '' });
    fireEvent.click(screen.getByTestId('timer-resume'));
    expect(spy).toHaveBeenCalledWith({ action: 'update', timer: 'a1', paused: false });
  });

  it('a ringing timer sounds the alarm until it is stopped', () => {
    useTimersStore.setState({ timers: [timer({ state: 'ringing' })] });
    render(<TimersBar />);
    expect(startAlarm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('timer-left')).toHaveTextContent('Done');
    const spy = vi.spyOn(api, 'timerAction').mockResolvedValue({ ok: true, message: '' });
    fireEvent.click(screen.getByTestId('timer-cancel'));
    expect(spy).toHaveBeenCalledWith({ action: 'cancel', timer: 'a1' });
    act(() => useTimersStore.getState().apply([]));
    expect(screen.queryByTestId('timers-bar')).toBeNull();
  });

  it('formats hours, minutes and seconds', () => {
    expect(clockLeft(3_725_000)).toBe('1:02:05');
    expect(clockLeft(5_000)).toBe('0:05');
  });
});

describe('TimersBar in the desktop shell', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.mocked(startAlarm).mockClear();
    useTimersStore.setState({ timers: [timer({ state: 'ringing' })] });
    (window as unknown as { patch?: unknown }).patch = { timersChanged: vi.fn() };
  });
  afterEach(() => {
    delete (window as unknown as { patch?: unknown }).patch;
    vi.useRealTimers();
  });

  it('does not sound the page alarm while the window is hidden: the shell rings it', () => {
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    render(<TimersBar />);
    expect(startAlarm).not.toHaveBeenCalled();
    vis.mockRestore();
  });

  it('sounds it while the window is visible', () => {
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    render(<TimersBar />);
    expect(startAlarm).toHaveBeenCalledTimes(1);
    vis.mockRestore();
  });
});
