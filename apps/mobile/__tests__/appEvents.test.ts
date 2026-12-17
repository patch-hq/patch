import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'android', Version: 35 } }));
vi.mock('../src/lib/buildInfo', () => ({ mobileBuildInfo: () => ({ version: '0.3.6' }) }));
vi.mock('expo-crypto', () => ({ randomUUID: () => '00000000-0000-4000-8000-000000000001' }));

import { emitAppEvent, onAppEvent } from '../src/lib/appEvents';
import { startAppEventSinks, stopAppEventSinks } from '../src/lib/appEventSinks';
import { readProblems, clearProblems } from '../src/lib/problemLog';
import { __forgetUsageStats, setUsageStatsEnabled, usageStatsEnabled } from '../src/lib/usageStats';
import { store } from '../src/lib/credential';

afterEach(() => {
  delete process.env['EXPO_PUBLIC_PATCH_TELEMETRY_URL'];
  stopAppEventSinks();
  clearProblems();
  store().remove('patch.usageStats.v1');
  __forgetUsageStats();
  vi.restoreAllMocks();
});

describe('app events', () => {
  it('a listener that throws is reported and does not stop the others or the emitter', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const heard = vi.fn();
    const offBad = onAppEvent(() => {
      throw new Error('boom');
    });
    const offGood = onAppEvent(heard);
    expect(() => emitAppEvent({ type: 'crash' })).not.toThrow();
    expect(heard).toHaveBeenCalledWith({ type: 'crash' });
    expect(err).toHaveBeenCalledWith(expect.stringContaining('boom'));
    offBad();
    offGood();
  });

  it('failures reach the problem log, and nothing is stored for stats while they are off', () => {
    startAppEventSinks();
    emitAppEvent({ type: 'dictation.failed', detail: 'mic failed' });
    emitAppEvent({ type: 'dictation.started', engine: 'phone' });
    expect(readProblems().map((p) => [p.kind, p.detail])).toEqual([['dictation', 'mic failed']]);
    expect(usageStatsEnabled()).toBe(false);
    expect(store().getString('patch.usageStats.v1')).toBeUndefined();
  });

  it('starting the sinks twice keeps each event once', () => {
    startAppEventSinks();
    startAppEventSinks();
    emitAppEvent({ type: 'update.failed', detail: 'bad bundle' });
    expect(readProblems()).toHaveLength(1);
  });

  it('events are counted once stats are on', () => {
    process.env['EXPO_PUBLIC_PATCH_TELEMETRY_URL'] = 'https://collector.example';
    startAppEventSinks();
    setUsageStatsEnabled(true);
    emitAppEvent({ type: 'dictation.started', engine: 'whisper' });
    const pending = JSON.parse(store().getString('patch.usageStats.v1')!).pending as Record<
      string,
      { dictations: { started: number } }
    >;
    expect(Object.values(pending)[0]!.dictations.started).toBe(1);
  });
});
