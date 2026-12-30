import { describe, expect, it } from 'vitest';
import type { HostHealthEvent } from '@patch/wire';
import { HostHealthTracker } from '../src/host-health.js';

const GB = 1024 ** 3;
const report = (over: Partial<HostHealthEvent> = {}): HostHealthEvent => ({
  type: 'host.health',
  hostId: 'h1',
  memTotalBytes: 16 * GB,
  memAvailableBytes: 8 * GB,
  swapTotalBytes: 4 * GB,
  swapUsedBytes: 0,
  load1: 1,
  cpuCount: 4,
  eventLoopLagMs: 5,
  intervalMs: 15_000,
  topProcesses: [],
  ...over,
});

function setup() {
  let now = 1_000_000;
  const tracker = new HostHealthTracker({ now: () => now });
  return { tracker, advance: (ms: number) => (now += ms) };
}

describe('HostHealthTracker', () => {
  describe('why a host dropped off', () => {
    it('says it went to sleep when its host reported sleeping after the last heartbeat', () => {
      const { tracker, advance } = setup();
      tracker.observe(report());
      advance(5_000);
      tracker.noteAsleep('h1', true);
      advance(60_000);
      tracker.observe({ type: 'host.offline', hostId: 'h1' });
      expect(tracker.offlineReason('h1')).toBe('asleep');
    });

    it('does not blame sleep once the host has woken, or for an old report', () => {
      const { tracker, advance } = setup();
      tracker.noteAsleep('h1', true);
      advance(120_000);
      tracker.observe(report());
      tracker.observe({ type: 'host.offline', hostId: 'h1' });
      expect(tracker.offlineReason('h1')).toBe('unresponsive');
      tracker.observe({ type: 'host.online', hostId: 'h1' });
      expect(tracker.offlineReason('h1')).toBeUndefined();
      tracker.observe(report());
      tracker.noteAsleep('h1', true);
      tracker.noteAsleep('h1', false);
      tracker.observe({ type: 'host.offline', hostId: 'h1' });
      expect(tracker.offlineReason('h1')).toBe('unresponsive');
    });

    it('says busy when its last report showed it struggling', () => {
      const { tracker } = setup();
      tracker.observe(report({ load1: 40, cpuCount: 4 }));
      tracker.observe({ type: 'host.offline', hostId: 'h1' });
      expect(tracker.offlineReason('h1')).toBe('busy:load');
    });

    it('has no reason for a host that never reported', () => {
      const { tracker } = setup();
      tracker.observe({ type: 'host.offline', hostId: 'h2' });
      expect(tracker.offlineReason('h2')).toBeUndefined();
    });
  });
});

describe('HostHealthTracker strain', () => {
  const GBn = 1024 ** 3;
  const memory = (freeGb: number) => ({
    memTotalBytes: 100 * GBn,
    memAvailableBytes: freeGb * GBn,
  });

  it('warns about memory at once and tells the listener only when the warning changes', () => {
    const changed: string[] = [];
    const tracker = new HostHealthTracker({ onStrainChange: (h) => changed.push(h) });
    tracker.observe(report(memory(50)));
    expect(tracker.strain('h1')).toEqual([]);
    expect(changed).toEqual([]);
    tracker.observe(report(memory(6)));
    expect(tracker.strain('h1')).toEqual([{ resource: 'memory', usedPercent: 94 }]);
    tracker.observe(report(memory(7)));
    expect(changed).toEqual(['h1']);
    tracker.observe(report(memory(50)));
    expect(tracker.strain('h1')).toEqual([]);
    expect(changed).toEqual(['h1', 'h1']);
  });

  it('warns about cpu only once load has held for three reports', () => {
    const tracker = new HostHealthTracker();
    tracker.observe(report({ load1: 12 }));
    tracker.observe(report({ load1: 12 }));
    expect(tracker.strain('h1')).toEqual([]);
    tracker.observe(report({ load1: 12 }));
    expect(tracker.strain('h1')).toEqual([{ resource: 'cpu', usedPercent: 300 }]);
    tracker.observe(report({ load1: 1 }));
    expect(tracker.strain('h1')).toEqual([]);
  });

  it('clears when the host goes offline', () => {
    const changed: string[] = [];
    const tracker = new HostHealthTracker({ onStrainChange: (h) => changed.push(h) });
    tracker.observe(report(memory(6)));
    tracker.observe({ type: 'host.offline', hostId: 'h1' });
    expect(tracker.strain('h1')).toEqual([]);
    expect(changed).toEqual(['h1', 'h1']);
  });
});
