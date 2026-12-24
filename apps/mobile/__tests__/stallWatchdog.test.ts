// lib/stallWatchdog.ts — a blocked JS thread is logged with what was open.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('expo-updates', () => ({ updateId: 'u1' }));
const { devLog } = vi.hoisted(() => ({ devLog: vi.fn() }));
vi.mock('../src/lib/devLog', () => ({ devLog }));

import * as RN from './stubs/react-native';
import { store } from '../src/lib/credential';
import { beginSession, clearExitLog, readExitLog } from '../src/lib/exitLog';
import { registerOverlay, setWatchdogRoute, startStallWatchdog } from '../src/lib/stallWatchdog';

const report = vi.fn();

beforeEach(() => {
  RN.AppState.currentState = 'active';
  report.mockReset();
  devLog.mockReset();
  vi.useFakeTimers();
  store().remove('patch.exitSession.v1');
  clearExitLog();
  beginSession(Date.now());
});
afterEach(() => vi.useRealTimers());

describe('stall watchdog', () => {
  it('logs nothing while ticks are on time', () => {
    const stop = startStallWatchdog(report);
    vi.advanceTimersByTime(5_000);
    stop();
    expect(readExitLog()).toEqual([]);
  });

  it('names the screen and the open overlay when a tick is late', () => {
    setWatchdogRoute('/chats/abc');
    const close = registerOverlay('AnchoredMenu (non-modal)');
    const stop = startStallWatchdog(report);
    vi.advanceTimersByTime(500);
    // the thread is blocked: the clock moves, no timer runs
    vi.setSystemTime(Date.now() + 6_000);
    vi.advanceTimersByTime(500);
    stop();
    close();
    const [entry] = readExitLog();
    expect(entry?.kind).toBe('stall');
    expect(entry?.detail).toContain('/chats/abc');
    expect(entry?.detail).toContain('AnchoredMenu (non-modal)');
    expect(devLog).toHaveBeenCalledWith(
      'stall',
      'JS thread blocked',
      { blockedMs: 6_000, detail: entry?.detail },
      'warn',
    );
  });

  it('saves the context so an unrecovered freeze is named on relaunch', () => {
    setWatchdogRoute('/chats/xyz');
    const stop = startStallWatchdog(report);
    vi.advanceTimersByTime(500);
    stop();
    beginSession(Date.now() + 60_000);
    expect(readExitLog().at(-1)?.detail).toContain('/chats/xyz');
  });

  it('reports a stall over 10s to the host, and keeps a shorter one on the phone', () => {
    setWatchdogRoute('/settings');
    const stop = startStallWatchdog(report);
    vi.advanceTimersByTime(500);
    vi.setSystemTime(Date.now() + 4_000);
    vi.advanceTimersByTime(500);
    expect(report).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 12_000);
    vi.advanceTimersByTime(500);
    stop();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).toContain('JS thread blocked for 12');
    expect(report.mock.calls[0]?.[0]).toContain('/settings');
    expect(readExitLog().filter((e) => e.kind === 'stall')).toHaveLength(2);
  });

  it('does not count time spent in the background when the app returns', () => {
    const stop = startStallWatchdog(report);
    vi.advanceTimersByTime(500);
    RN.__emitAppStateChange('background');
    // Android freezes the app: the clock runs 30 min, no timer fires
    vi.setSystemTime(Date.now() + 30 * 60_000);
    RN.__emitAppStateChange('active');
    vi.advanceTimersByTime(500);
    stop();
    expect(report).not.toHaveBeenCalled();
    expect(readExitLog().filter((e) => e.kind === 'stall')).toHaveLength(0);
  });

  it('does not count a tick that runs before the active event arrives', () => {
    const stop = startStallWatchdog(report);
    vi.advanceTimersByTime(500);
    RN.__emitAppStateChange('background');
    vi.setSystemTime(Date.now() + 30 * 60_000);
    vi.advanceTimersByTime(500);
    RN.__emitAppStateChange('active');
    vi.advanceTimersByTime(500);
    stop();
    expect(report).not.toHaveBeenCalled();
  });

  it('still catches a 15s block after returning to the foreground, and says how long the app had been active', () => {
    const stop = startStallWatchdog(report);
    RN.__emitAppStateChange('background');
    RN.__emitAppStateChange('active');
    vi.advanceTimersByTime(20_000);
    vi.setSystemTime(Date.now() + 15_000);
    vi.advanceTimersByTime(500);
    stop();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).toContain('JS thread blocked for 15');
    expect(report.mock.calls[0]?.[0]).toContain('after 20.0s active');
  });

  it('stops listening to AppState on teardown', () => {
    const stop = startStallWatchdog(report);
    stop();
    expect(RN.AppState._listeners.get('change')?.size ?? 0).toBe(0);
  });
});
