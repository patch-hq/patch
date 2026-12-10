// Wake-time wording for the snooze sheet, toast and sidebar (spec/14 § Snooze
// sheet): HH:MM today, `Fri 08:00` within 6 days, `Thu 22 Oct` beyond.

import { describe, it, expect } from 'vitest';
import { formatSnoozeMoment, formatWakeAt } from '../src/index.js';

// Thu 15 Oct 2026, 16:05 local.
const NOW = new Date(2026, 9, 15, 16, 5).getTime();

describe('formatWakeAt', () => {
  it('is HH:MM for today, 24-hour', () => {
    expect(formatWakeAt(new Date(2026, 9, 15, 17, 0).getTime(), NOW)).toBe('17:00');
    expect(formatWakeAt(new Date(2026, 9, 15, 0, 7).getTime(), NOW)).toBe('00:07');
  });
  it('is weekday + time within the next 6 days', () => {
    expect(formatWakeAt(new Date(2026, 9, 16, 8, 0).getTime(), NOW)).toBe('Fri 08:00');
    expect(formatWakeAt(new Date(2026, 9, 21, 23, 30).getTime(), NOW)).toBe('Wed 23:30');
  });
  it('is weekday, day and month beyond that', () => {
    expect(formatWakeAt(new Date(2026, 9, 22, 8, 0).getTime(), NOW)).toBe('Thu 22 Oct');
    expect(formatWakeAt(new Date(2026, 10, 3, 8, 0).getTime(), NOW)).toBe('Tue 3 Nov');
  });
  it('treats midnight crossing as tomorrow, not today', () => {
    expect(formatWakeAt(new Date(2026, 9, 16, 0, 1).getTime(), NOW)).toBe('Fri 00:01');
  });
});

describe('formatSnoozeMoment', () => {
  const wake = new Date(2026, 9, 15, 8, 0).getTime();
  it('puts a weekday before a time that is not on the wake day', () => {
    expect(formatSnoozeMoment(new Date(2026, 9, 14, 19, 42).getTime(), wake)).toBe('Wed 19:42');
    expect(formatSnoozeMoment(new Date(2026, 9, 15, 3, 52).getTime(), wake)).toBe('03:52');
  });
});
