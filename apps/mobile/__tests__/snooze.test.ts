// Phone-side snooze helper (spec/04 § Snooze): the "is this chat snoozed"
// derivation. The rows of the sheet and their resolution are tested in @patch/wire.

import { describe, it, expect } from 'vitest';
import { isSnoozed } from '@patch/client';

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
