import { describe, expect, it } from 'vitest';
import type { HostHealthEvent } from '@patch/wire';
import { HostHealthTracker } from '../src/host-health.js';

const report = (memAvailableBytes: number): HostHealthEvent => ({
  type: 'host.health',
  hostId: 'h1',
  memTotalBytes: 100,
  memAvailableBytes,
  load1: 1,
  cpuCount: 4,
  eventLoopLagMs: 5,
  intervalMs: 15_000,
  topProcesses: [],
});

describe('HostHealthTracker', () => {
  it('follows memory going critical and recovering, telling the listener only of a change', () => {
    const changed: string[] = [];
    const tracker = new HostHealthTracker({ onCriticalChange: (h) => changed.push(h) });
    tracker.observe(report(50));
    expect(tracker.critical('h1')).toBe(false);
    tracker.observe(report(2));
    tracker.observe(report(1));
    expect(tracker.critical('h1')).toBe(true);
    expect(changed).toEqual(['h1']);
    tracker.observe(report(50));
    expect(tracker.critical('h1')).toBe(false);
    expect(changed).toEqual(['h1', 'h1']);
  });

  it('forgets a host that went offline', () => {
    const tracker = new HostHealthTracker();
    tracker.observe(report(2));
    tracker.observe({ type: 'host.offline', hostId: 'h1' });
    expect(tracker.critical('h1')).toBe(false);
  });
});
