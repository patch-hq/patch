import { describe, it, expect } from 'vitest';
import { bedtimeState } from '../src/tv-bedtime.js';

const at = (iso: string): number => Date.parse(iso);
const b = { start: '22:00', end: '08:00' };

describe('bedtimeState', () => {
  it('is not bedtime in the afternoon', () => {
    expect(bedtimeState(at('2026-12-01T15:00:00Z'), 'Europe/London', b)).toEqual({
      active: false,
      night: '2026-12-01',
    });
  });
  it('starts at the start time, named for that evening', () => {
    expect(bedtimeState(at('2026-12-01T22:00:00Z'), 'Europe/London', b)).toEqual({
      active: true,
      night: '2026-12-01',
    });
  });
  it('after midnight it is still the night that began the evening before', () => {
    expect(bedtimeState(at('2026-12-02T03:30:00Z'), 'Europe/London', b)).toEqual({
      active: true,
      night: '2026-12-01',
    });
  });
  it('ends at the end time', () => {
    expect(bedtimeState(at('2026-12-02T08:00:00Z'), 'Europe/London', b).active).toBe(false);
  });
  it('reads the time in the account zone, not UTC', () => {
    // 22:30 in summer London is 21:30 UTC.
    expect(bedtimeState(at('2026-07-01T21:30:00Z'), 'Europe/London', b).active).toBe(true);
    expect(bedtimeState(at('2026-07-01T21:30:00Z'), 'UTC', b).active).toBe(false);
  });
  it('handles a window inside one day', () => {
    const day = { start: '13:00', end: '15:00' };
    expect(bedtimeState(at('2026-12-01T14:00:00Z'), 'UTC', day)).toEqual({
      active: true,
      night: '2026-12-01',
    });
    expect(bedtimeState(at('2026-12-01T16:00:00Z'), 'UTC', day).active).toBe(false);
  });
  it('refuses a window with no length', () => {
    expect(() => bedtimeState(0, 'UTC', { start: '22:00', end: '22:00' })).toThrow();
  });
});
