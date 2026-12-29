import { describe, expect, it } from 'vitest';
import {
  assessHostHealth,
  describeHostOffline,
  describeHostStrain,
  hostStrain,
} from '../src/host-health.js';

const GB = 1024 ** 3;
const base = {
  memTotalBytes: 16 * GB,
  memAvailableBytes: 8 * GB,
  swapTotalBytes: 4 * GB,
  swapUsedBytes: 0,
  load1: 1,
  cpuCount: 4,
  eventLoopLagMs: 5,
};

describe('assessHostHealth', () => {
  it('is quiet on a healthy host', () => {
    expect(assessHostHealth(base)).toEqual({ reasons: [], critical: false });
  });

  it('flags low memory, critical only when swap is gone or memory is nearly out', () => {
    const low = { ...base, memAvailableBytes: 1 * GB };
    expect(assessHostHealth(low)).toEqual({ reasons: ['memory'], critical: false });
    expect(assessHostHealth({ ...low, swapUsedBytes: 4 * GB })).toEqual({
      reasons: ['memory'],
      critical: true,
    });
    expect(assessHostHealth({ ...base, memAvailableBytes: 0.3 * GB }).critical).toBe(true);
  });

  it('does not call full swap alone a problem', () => {
    expect(assessHostHealth({ ...base, swapUsedBytes: 4 * GB }).reasons).toEqual([]);
  });

  it('flags load and event-loop lag, and says nothing about memory it cannot measure', () => {
    const r = assessHostHealth({
      load1: 60,
      cpuCount: 4,
      eventLoopLagMs: 3000,
    });
    expect(r).toEqual({ reasons: ['load', 'lag'], critical: false });
  });
});

describe('offline wording', () => {
  it('words the reasons a host dropped', () => {
    expect(describeHostOffline('Mac', 'battery')).toBe('Mac is offline');
    expect(describeHostOffline('Mac', 'asleep')).toBe('Mac went to sleep');
    expect(describeHostOffline('Mac', 'unresponsive')).toBe('Mac stopped responding');
    expect(describeHostOffline('Mac', undefined)).toBe('Mac is offline');
    expect(describeHostOffline('Mac', 'busy:load', 5_000)).toBe(
      'Mac is busy (heavy CPU load), retrying',
    );
    expect(describeHostOffline('Mac', 'busy:load', 600_000)).toBe('Mac is offline');
  });
});

describe('hostStrain', () => {
  const disk = { diskTotalBytes: 100 * GB, diskFreeBytes: 50 * GB };
  it('is empty on a healthy host', () => {
    expect(hostStrain({ ...base, ...disk })).toEqual([]);
  });
  it('flags disk at 90% used and leaves it out when unmeasured', () => {
    expect(hostStrain({ ...base, diskTotalBytes: 100 * GB, diskFreeBytes: 6 * GB })).toEqual([
      { resource: 'disk', usedPercent: 94 },
    ]);
    expect(hostStrain({ ...base })).toEqual([]);
  });
  it('flags memory with the critical mark, and cpu above two per core', () => {
    expect(hostStrain({ ...base, memAvailableBytes: 0.3 * GB, load1: 12 })).toEqual([
      { resource: 'memory', usedPercent: 98, critical: true },
      { resource: 'cpu', usedPercent: 300 },
    ]);
  });
});

describe('describeHostStrain', () => {
  it('names one, several, cpu and critical', () => {
    expect(describeHostStrain('Netcup', [{ resource: 'disk', usedPercent: 94 }]).text).toBe(
      'Netcup is low on disk space. Disk 94% used.',
    );
    expect(
      describeHostStrain('Netcup', [
        { resource: 'disk', usedPercent: 94 },
        { resource: 'memory', usedPercent: 91 },
      ]).text,
    ).toBe('Netcup is low on disk space and memory. Disk 94% used. Memory 91% used.');
    expect(describeHostStrain('Netcup', [{ resource: 'cpu', usedPercent: 340 }]).text).toBe(
      'Netcup is under heavy CPU load. Load 3.4 per core.',
    );
    const crit = describeHostStrain('Netcup', [
      { resource: 'memory', usedPercent: 98, critical: true },
    ]);
    expect(crit.critical).toBe(true);
    expect(crit.text).toContain('almost out of memory');
  });
});
