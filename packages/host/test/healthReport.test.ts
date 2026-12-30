import { describe, expect, it } from 'vitest';
import { parseMeminfo, sustainedLag } from '../src/healthReport.js';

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

describe('sustainedLag', () => {
  it('ignores a single stalled window', () => {
    expect(sustainedLag(5, 2500)).toBe(5);
    expect(sustainedLag(2500, 5)).toBe(5);
  });
  it('reports lag that lasted two windows', () => {
    expect(sustainedLag(1800, 2500)).toBe(1800);
  });
});
