import { describe, expect, it } from 'vitest';
import { memoryCritical } from '../src/host-health.js';

const base = {
  memTotalBytes: 100,
  memAvailableBytes: 50,
  swapTotalBytes: 100,
  swapUsedBytes: 0,
};

describe('memoryCritical', () => {
  it('is false on a healthy host, and when memory was not measured', () => {
    expect(memoryCritical(base)).toBe(false);
    expect(memoryCritical({})).toBe(false);
  });

  it('needs memory nearly out, or low with swap gone', () => {
    expect(memoryCritical({ ...base, memAvailableBytes: 3 })).toBe(true);
    expect(memoryCritical({ ...base, memAvailableBytes: 6 })).toBe(false);
    expect(memoryCritical({ ...base, memAvailableBytes: 6, swapUsedBytes: 95 })).toBe(true);
    expect(memoryCritical({ ...base, swapUsedBytes: 100 })).toBe(false);
  });
});
