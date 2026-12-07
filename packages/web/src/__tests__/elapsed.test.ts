import { describe, it, expect } from 'vitest';
import { formatElapsed, formatStopwatch } from '../lib/elapsed.js';

describe('formatStopwatch', () => {
  it('reads as m:ss, with hours past an hour', () => {
    expect(formatStopwatch(42_000)).toBe('0:42');
    expect(formatStopwatch(725_000)).toBe('12:05');
    expect(formatStopwatch(3_753_000)).toBe('1:02:33');
  });
});

describe('formatElapsed', () => {
  it('renders seconds under a minute', () => {
    expect(formatElapsed(0, 45_000)).toBe('45s');
  });

  it('renders minutes and seconds under an hour', () => {
    expect(formatElapsed(0, 3 * 60_000 + 4_000)).toBe('3m 04s');
  });

  it('renders hours and minutes past an hour', () => {
    expect(formatElapsed(0, 60 * 60_000 + 2 * 60_000)).toBe('1h 02m');
  });

  it('never goes negative — a clock skew reads as 0s', () => {
    expect(formatElapsed(10_000, 0)).toBe('0s');
  });
});
