// The desktop shell is handed every change in the timers, and a Stop on its
// native notification cancels the timer (spec/16 § Timers and alarms).

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Timer } from '@patch/wire';
import { initDesktopTimers } from '../lib/desktopTimers.js';
import { useTimersStore } from '../stores/timersStore.js';
import { api } from '../api/rest.js';

const t: Timer = {
  id: 'a1',
  label: 'tea',
  kind: 'timer',
  endsAt: 5,
  totalMs: 1000,
  state: 'ringing',
};

afterEach(() => {
  delete (window as unknown as { patch?: unknown }).patch;
  useTimersStore.setState({ timers: [] });
});

describe('initDesktopTimers', () => {
  it('does nothing in a browser', () => {
    expect(() => initDesktopTimers()()).not.toThrow();
  });

  it('sends the timers now and after each change, and Stop cancels the timer', () => {
    let stop: (e: { timerId: string }) => void = () => undefined;
    const timersChanged = vi.fn();
    (window as unknown as { patch: unknown }).patch = {
      timersChanged,
      onTimerStop: (cb: typeof stop) => {
        stop = cb;
        return () => undefined;
      },
    };
    const spy = vi.spyOn(api, 'timerAction').mockResolvedValue({ ok: true, message: '' });
    const off = initDesktopTimers();
    expect(timersChanged).toHaveBeenLastCalledWith([]);
    useTimersStore.getState().apply([t]);
    expect(timersChanged).toHaveBeenLastCalledWith([t]);
    stop({ timerId: 'a1' });
    expect(spy).toHaveBeenCalledWith({ action: 'cancel', timer: 'a1' });
    off();
    useTimersStore.getState().apply([]);
    expect(timersChanged).toHaveBeenCalledTimes(2);
  });
});
