// Phone-side snooze helpers (spec/04 § Snooze): the typed custom time, the "is this chat
// snoozed" derivation and the compact wake time for a row. The rows of the sheet and
// their resolution are tested in @patch/wire.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { formatWakeTimeCompact, parseCustomSnooze } from '../src/lib/snooze';
import { SNOOZE_UNTIL_COMPLETE } from '@patch/wire';
import { isSnoozed } from '../src/stores/types';

afterEach(() => {
  vi.useRealTimers();
});

describe('parseCustomSnooze', () => {
  const now = new Date(2026, 9, 15, 12, 0, 0).getTime();
  it('parses a local date and time', () => {
    expect(parseCustomSnooze('2026-10-16 09:30', now)).toBe(new Date(2026, 9, 16, 9, 30).getTime());
  });
  it('rejects malformed, impossible and past input', () => {
    expect(() => parseCustomSnooze('tomorrow', now)).toThrow(/YYYY-MM-DD/);
    expect(() => parseCustomSnooze('2026-02-31 09:00', now)).toThrow(/does not exist/);
    expect(() => parseCustomSnooze('2026-10-15 11:00', now)).toThrow(/future/);
  });
});

describe('isSnoozed', () => {
  it('is false when snoozedUntil is null', () => {
    expect(isSnoozed({ snoozedUntil: null }, 1_000)).toBe(false);
  });

  it('is true only while the wake time is still in the future', () => {
    expect(isSnoozed({ snoozedUntil: 2_000 }, 1_000)).toBe(true);
    expect(isSnoozed({ snoozedUntil: 1_000 }, 1_000)).toBe(false);
    expect(isSnoozed({ snoozedUntil: 500 }, 1_000)).toBe(false);
  });

  it('derives from the clock rather than a stored flag, so a lapsed snooze needs no event', () => {
    const row = { snoozedUntil: 5_000 };
    expect(isSnoozed(row, 4_999)).toBe(true);
    // Same row object, later clock — no mutation, no host round-trip.
    expect(isSnoozed(row, 5_001)).toBe(false);
  });
});

describe('formatWakeTimeCompact — sized for the row timestamp slot', () => {
  it("says 'done' for an until-complete snooze, not the sentinel's date", () => {
    expect(formatWakeTimeCompact(SNOOZE_UNTIL_COMPLETE)).toBe('done');
  });

  it('a bare time for a wake later today', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 25, 9, 0, 0));
    const out = formatWakeTimeCompact(new Date(2026, 7, 25, 17, 30, 0).getTime());
    expect(out).toMatch(/^\d{1,2}[:.]\d{2}/);
  });

  it('a bare weekday within the coming week', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 25, 9, 0, 0));
    const out = formatWakeTimeCompact(new Date(2026, 7, 27, 9, 30, 0).getTime());
    expect(out).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
  });

  it('a day and month a week or more out, where a weekday alone would be ambiguous', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 7, 25, 9, 0, 0));
    const out = formatWakeTimeCompact(new Date(2026, 8, 1, 9, 0, 0).getTime());
    expect(out).not.toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
    expect(out).toMatch(/1/);
    expect(out).toMatch(/Sep/);
  });
});
