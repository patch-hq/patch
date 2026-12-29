import { describe, expect, it } from 'vitest';
import {
  createHealthSampler,
  groupProcesses,
  parseMeminfo,
  sustainedLag,
} from '../src/healthReport.js';

describe('parseMeminfo', () => {
  it('reads memory and swap in bytes', () => {
    const m = parseMeminfo(
      'MemTotal:       16000000 kB\nMemFree: 1 kB\nMemAvailable:    1000000 kB\nSwapTotal:       4000000 kB\nSwapFree:        500000 kB\n',
    );
    expect(m).toEqual({
      memTotalBytes: 16000000 * 1024,
      memAvailableBytes: 1000000 * 1024,
      swapTotalBytes: 4000000 * 1024,
      swapUsedBytes: 3500000 * 1024,
    });
  });

  it('throws loudly when a field is missing', () => {
    expect(() => parseMeminfo('MemTotal: 1 kB\n')).toThrow(/MemAvailable/);
  });
});

describe('groupProcesses', () => {
  it('groups look-alikes, names interpreter scripts, biggest first', () => {
    const out = [
      ' 2097152 node node /repo/node_modules/vitest/vitest.mjs run',
      ' 2097152 node node /repo/node_modules/vitest/vitest.mjs run',
      '  102400 sshd sshd: tom',
      ' 1048576 claude claude --resume x',
    ].join('\n');
    expect(groupProcesses(out)).toEqual([
      { name: 'vitest', count: 2, rssBytes: 4194304 * 1024 },
      { name: 'claude', count: 1, rssBytes: 1048576 * 1024 },
      { name: 'sshd', count: 1, rssBytes: 102400 * 1024 },
    ]);
  });
});

describe('sustainedLag', () => {
  it('ignores a single stalled window', () => {
    expect(sustainedLag(5, 2500)).toBe(5);
    expect(sustainedLag(2500, 5)).toBe(5);
  });
  it('reports lag that lasted two windows', () => {
    expect(sustainedLag(1800, 2500)).toBe(1800);
  });
});

describe('createHealthSampler', () => {
  it('reports the disk the host keeps its work on', async () => {
    const sampler = createHealthSampler();
    const sample = await sampler.sample();
    sampler.stop();
    expect(sample.diskTotalBytes).toBeGreaterThan(0);
    expect(sample.diskFreeBytes).toBeGreaterThanOrEqual(0);
    expect(sample.diskFreeBytes).toBeLessThanOrEqual(sample.diskTotalBytes!);
  });
});
