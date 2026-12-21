import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timer } from '@patch/wire';
import { TOAST_TTL_MS, timerRowView, useToastClock } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useToastClock', () => {
  let hold: (held: boolean) => void;
  const dismiss = vi.fn();
  const mount = (level: 'error' | 'info' | 'ok'): void => {
    const Probe = (): null => {
      hold = useToastClock({ id: 1, level }, dismiss).hold;
      return null;
    };
    act(() => void create(createElement(Probe)));
  };
  beforeEach(() => {
    vi.useFakeTimers();
    dismiss.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('dismisses a transient toast after the TTL', () => {
    mount('info');
    act(() => void vi.advanceTimersByTime(TOAST_TTL_MS - 1));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledWith(1);
  });

  it('never dismisses an error', () => {
    mount('error');
    act(() => void vi.advanceTimersByTime(TOAST_TTL_MS * 5));
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('stops while held and resumes with what was left', () => {
    mount('ok');
    act(() => void vi.advanceTimersByTime(3000));
    act(() => hold(true));
    act(() => void vi.advanceTimersByTime(TOAST_TTL_MS * 5));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => hold(false));
    act(() => void vi.advanceTimersByTime(999));
    expect(dismiss).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });
});

describe('timerRowView', () => {
  const t = (over: Partial<Timer>): Timer =>
    ({ id: 'a', kind: 'timer', label: '', state: 'running', endsAt: 10_000, ...over }) as Timer;

  it('counts a running timer down and names it by kind when unlabelled', () => {
    expect(timerRowView(t({}), 5_000)).toEqual({
      name: 'Timer',
      ringing: false,
      paused: false,
      face: '0:05',
    });
    expect(timerRowView(t({ kind: 'alarm' }), 0).name).toBe('Alarm');
    expect(timerRowView(t({ label: 'Tea' }), 0).name).toBe('Tea');
  });

  it('shows the time held while paused, and Done once ringing', () => {
    expect(timerRowView(t({ state: 'paused', leftMs: 61_000 }), 9_999)).toMatchObject({
      paused: true,
      face: '1:01',
    });
    expect(timerRowView(t({ state: 'ringing' }), 0)).toMatchObject({ ringing: true, face: 'Done' });
  });
});
