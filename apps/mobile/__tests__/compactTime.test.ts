import { describe, it, expect } from 'vitest';
import { compactTime } from '../src/lib/compactTime';

// Wednesday 25 Aug 2026, 10:00 UTC (the suite runs in UTC).
const NOW = new Date('2026-08-25T10:00:00Z').getTime();
const t = (iso: string): string => compactTime(new Date(iso).getTime(), NOW);

describe('compactTime', () => {
  it('is the clock time today, past or future', () => {
    expect(t('2026-08-25T01:44:00Z')).toBe('01:44');
    expect(t('2026-08-25T17:30:00Z')).toBe('17:30');
  });

  it('is a bare weekday within six days either side of today', () => {
    expect(t('2026-08-24T23:00:00Z')).toBe('Mon');
    expect(t('2026-08-19T12:00:00Z')).toBe('Wed');
    expect(t('2026-08-27T09:30:00Z')).toBe('Thu');
    expect(t('2026-08-31T09:30:00Z')).toBe('Mon');
  });

  it('is the day and month beyond that, so a weekday never names today', () => {
    expect(t('2026-09-01T09:00:00Z')).toBe('1 Sept');
    expect(t('2026-08-18T09:00:00Z')).toBe('18 Aug');
  });
});
