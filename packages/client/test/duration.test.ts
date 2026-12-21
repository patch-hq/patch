import { describe, it, expect } from 'vitest';
import { formatDuration } from '../src/index.js';

describe('formatDuration', () => {
  it('clock: counts down, rounding up, hours only when present', () => {
    expect(formatDuration(3_725_000, 'clock')).toBe('1:02:05');
    expect(formatDuration(5_000, 'clock')).toBe('0:05');
    expect(formatDuration(4_100, 'clock')).toBe('0:05');
    expect(formatDuration(-1, 'clock')).toBe('0:00');
  });

  it('elapsed: counts up, rounding down, hours only when present', () => {
    expect(formatDuration(24_900, 'elapsed')).toBe('0:24');
    expect(formatDuration(3_753_000, 'elapsed')).toBe('1:02:33');
    expect(formatDuration(-5, 'elapsed')).toBe('0:00');
  });

  it('words: a sentence, never a zero', () => {
    expect(formatDuration(0, 'words')).toBe('any moment now');
    expect(formatDuration(30_000, 'words')).toBe('less than a minute');
    expect(formatDuration(58 * 60_000, 'words')).toBe('58 minutes');
    expect(formatDuration(63 * 60_000, 'words')).toBe('1 hour 3 minutes');
    expect(formatDuration(26 * 3_600_000, 'words')).toBe('1 day 2 hours');
    expect(formatDuration(48 * 3_600_000, 'words')).toBe('2 days');
    expect(formatDuration(2 * 3_600_000, 'words')).toBe('2 hours');
  });
});
