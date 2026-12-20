// The phone's timers bar (spec/16 § Timers and alarms): fed by `timers.changed`,
// counts down against the clock, holds a paused timer's time, and drives the
// shared timers request.

import { useTimersStore } from '@patch/client';
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { Timer } from '@patch/wire';
import { renderRN, queryHost, findHost, byTestId, textOf, actSync } from './testUtils/render';
import { TimersBar, clockLeft } from '../src/components/TimersBar';
import { mockClientApi } from './testUtils/mockClientApi';

const apiMocks = vi.hoisted(() => ({
  timerAction: vi.fn(async (): Promise<unknown> => ({ ok: true, message: '' })),
}));
mockClientApi(apiMocks);

const T0 = 1_800_000_000_000;
const timer = (over: Partial<Timer>): Timer => ({
  id: 'a1',
  label: 'pasta',
  kind: 'timer',
  endsAt: T0 + 90_000,
  totalMs: 600_000,
  state: 'running',
  ...over,
});

describe('TimersBar (phone)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    useTimersStore.setState({ timers: [] });
    apiMocks.timerAction.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('renders nothing with no timers', () => {
    const r = renderRN(<TimersBar />);
    expect(queryHost(r.root, byTestId('timers-bar'))).toBeNull();
  });

  it('counts down against the clock', () => {
    useTimersStore.setState({ timers: [timer({})] });
    const r = renderRN(<TimersBar />);
    expect(textOf(findHost(r.root, byTestId('timer-left')))).toBe('1:30');
    act(() => void vi.advanceTimersByTime(30_000));
    expect(textOf(findHost(r.root, byTestId('timer-left')))).toBe('1:00');
  });

  it('a paused timer holds its time and resumes through the shared request', () => {
    useTimersStore.setState({ timers: [timer({ state: 'paused', leftMs: 45_000 })] });
    const r = renderRN(<TimersBar />);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(textOf(findHost(r.root, byTestId('timer-left')))).toBe('0:45');
    actSync(() => {
      (findHost(r.root, byTestId('timer-resume')).props.onPress as () => void)();
    });
    expect(apiMocks.timerAction).toHaveBeenCalledWith({
      action: 'update',
      timer: 'a1',
      paused: false,
    });
  });

  it('a ringing timer says Done and Stop cancels it', () => {
    useTimersStore.setState({ timers: [timer({ state: 'ringing' })] });
    const r = renderRN(<TimersBar />);
    expect(textOf(findHost(r.root, byTestId('timer-left')))).toBe('Done');
    actSync(() => {
      (findHost(r.root, byTestId('timer-cancel')).props.onPress as () => void)();
    });
    expect(apiMocks.timerAction).toHaveBeenCalledWith({ action: 'cancel', timer: 'a1' });
  });

  it('formats hours, minutes and seconds', () => {
    expect(clockLeft(3_725_000)).toBe('1:02:05');
    expect(clockLeft(5_000)).toBe('0:05');
  });
});
