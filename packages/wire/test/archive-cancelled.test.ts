import { describe, it, expect } from 'vitest';
import { archiveConfirmation, nothingCancelled } from '../src/archive-cancelled.js';

const none = { turn: false, wake: null, goal: null, watches: 0, agents: 0 };

describe('archiveConfirmation', () => {
  it('says only Archived when nothing was in flight', () => {
    expect(nothingCancelled(none)).toBe(true);
    expect(archiveConfirmation(none)).toBe('Archived.');
    expect(archiveConfirmation(undefined)).toBe('Archived.');
  });

  it('names a wake by its day', () => {
    const now = Date.parse('2026-12-12T10:00:00Z'); // Saturday
    const fireAt = Date.parse('2026-12-14T09:00:00Z'); // Monday
    expect(archiveConfirmation({ ...none, wake: { fireAt } }, { now, timeZone: 'UTC' })).toBe(
      'Archived. Cancelled its wake Monday 09:00.',
    );
  });

  it('lists several things in plain words', () => {
    const text = archiveConfirmation(
      { ...none, turn: true, watches: 2, agents: 1 },
      { now: 0, timeZone: 'UTC' },
    );
    expect(text).toBe(
      'Archived. Cancelled its running turn, 2 running watches and 1 running sub-agent.',
    );
  });
});
