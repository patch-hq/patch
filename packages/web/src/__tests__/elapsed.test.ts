import { describe, it, expect } from 'vitest';
import { formatStopwatch } from '../lib/elapsed.js';

describe('formatStopwatch', () => {
  it('reads as m:ss, with hours past an hour', () => {
    expect(formatStopwatch(42_000)).toBe('0:42');
    expect(formatStopwatch(725_000)).toBe('12:05');
    expect(formatStopwatch(3_753_000)).toBe('1:02:33');
  });
});
