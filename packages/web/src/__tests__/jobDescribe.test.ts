// jobDescribe — human-readable trigger labels
// (spec/14 ## Jobs view + design/web-lo-fi-schedules.html).

import { describe, it, expect } from 'vitest';
import { describeTrigger, describeCron } from '../lib/jobDescribe.js';

// The list's describeCron is a thin wrapper: @patch/wire does the phrasing
// (pinned exhaustively in packages/wire/test/cron-describe.test.ts) and this
// adds the `cron · <expr>` fallback a list cell wants when wire returns ''.
describe('describeCron', () => {
  it('renders weekdays at a minute time', () => {
    expect(describeCron('57 8 * * 1-5')).toBe('weekdays at 8:57am');
  });
  it('renders on-the-hour times as Xam/Xpm', () => {
    expect(describeCron('0 9 * * 0')).toBe('Sundays at 9am');
    expect(describeCron('0 19 * * 1')).toBe('Mondays at 7pm');
  });
  it('renders every day', () => {
    expect(describeCron('0 8 * * *')).toBe('every day at 8am');
  });
  it('renders midnight and noon as 12am/12pm', () => {
    expect(describeCron('0 0 * * *')).toBe('every day at 12am');
    expect(describeCron('0 12 * * *')).toBe('every day at 12pm');
  });
  // These used to be the list's whole blind spot — 5 of the 16 distinct crons
  // in the user's live fleet rendered as `cron · <expr>` because the local describer
  // only understood a fixed minute + hour. They are phrased now.
  it('renders the interval and windowed shapes that used to fall back', () => {
    expect(describeCron('*/5 * * * *')).toBe('every 5 minutes');
    expect(describeCron('*/15 * * * *')).toBe('every 15 minutes');
    expect(describeCron('0 */4 * * *')).toBe('every 4 hours');
    expect(describeCron('*/30 8-20 * * *')).toBe('every 30 minutes between 8am and 8pm');
    expect(describeCron('*/30 7-22 * * *')).toBe('every 30 minutes between 7am and 10pm');
    expect(describeCron('0,30 7-22 * * *')).toBe('every 30 minutes between 7am and 10pm');
    expect(describeCron('17 7,11,15,19 * * *')).toBe('at 7:17am, 11:17am, 3:17pm and 7:17pm');
  });
  it('falls back when the expression does not have exactly 5 fields', () => {
    expect(describeCron('* * * *')).toBe('cron · * * * *');
  });
  it('falls back when a sub-hour interval is crossed with a single hour', () => {
    expect(describeCron('*/5 8 * * *')).toBe('cron · */5 8 * * *');
  });
  it('falls back when minute/hour are non-numeric', () => {
    expect(describeCron('x 8 y * *')).toBe('cron · x 8 y * *');
  });
  it('falls back when minute or hour is out of range', () => {
    expect(describeCron('60 8 * * *')).toBe('cron · 60 8 * * *');
    expect(describeCron('0 24 * * *')).toBe('cron · 0 24 * * *');
  });
  it('renders weekends for both dow orderings', () => {
    expect(describeCron('0 8 * * 0,6')).toBe('weekends at 8am');
    expect(describeCron('0 8 * * 6,0')).toBe('weekends at 8am');
  });
  it('renders a comma list of named days when dom is wildcard', () => {
    expect(describeCron('0 8 * * 1,3,5')).toBe('Monday, Wednesday, Friday at 8am');
  });
  it('renders "the Nth" when a specific day-of-month is set', () => {
    expect(describeCron('0 8 1 * *')).toBe('the 1st at 8am');
    expect(describeCron('0 8 2 * *')).toBe('the 2nd at 8am');
    expect(describeCron('0 8 3 * *')).toBe('the 3rd at 8am');
    expect(describeCron('0 8 11 * *')).toBe('the 11th at 8am');
    expect(describeCron('0 8 12 * *')).toBe('the 12th at 8am');
    expect(describeCron('0 8 13 * *')).toBe('the 13th at 8am');
    expect(describeCron('0 8 21 * *')).toBe('the 21st at 8am');
    expect(describeCron('0 8 22 * *')).toBe('the 22nd at 8am');
    expect(describeCron('0 8 23 * *')).toBe('the 23rd at 8am');
  });
  it('falls back to the raw expression when the month field is not a wildcard', () => {
    expect(describeCron('0 8 * 6 *')).toBe('cron · 0 8 * 6 *');
  });
  it('falls back when no time and no day rule matches (raw dow, no clock)', () => {
    expect(describeCron('x 8 * * 2')).toBe('cron · x 8 * * 2');
  });
});

describe('describeTrigger', () => {
  it('describes a todoist-scheme webhook as a Todoist event', () => {
    expect(describeTrigger({ type: 'webhook', check: { type: 'none' }, preset: 'todoist' })).toBe(
      'Todoist event',
    );
  });
  it('describes a webhook trigger by scheme', () => {
    expect(describeTrigger({ type: 'webhook', check: { type: 'none' }, preset: 'github' })).toBe(
      'GitHub event',
    );
    expect(describeTrigger({ type: 'webhook', check: { type: 'none' } })).toBe('Incoming request');
  });
});

// spec/14 § Jobs view — the schedule label names the zone it runs in whenever
// that is not the reader's own. the user's jobs read "9am" on the row and fired at
// 10:00 BST; a bare cron field rendering cannot say which of the two it means.
describe('describeTrigger — cron zone', () => {
  it('adds nothing when the job runs in the viewer\u2019s own zone', () => {
    expect(
      describeTrigger(
        { type: 'cron', expression: '0 9 * * 1-5', timezone: 'Europe/London' },
        'Europe/London',
      ),
    ).toBe('weekdays at 9am');
  });

  it('names the zone when the job runs somewhere else', () => {
    expect(
      describeTrigger(
        { type: 'cron', expression: '0 9 * * 1-5', timezone: 'Europe/London' },
        'America/New_York',
      ),
    ).toBe('weekdays at 9am \u00b7 Europe/London');
  });

  it('names UTC for a job carrying no zone, read from a zone that is not UTC', () => {
    expect(describeTrigger({ type: 'cron', expression: '0 9 * * *' }, 'Europe/London')).toBe(
      'every day at 9am \u00b7 UTC',
    );
  });

  it('stays quiet about UTC for a viewer already in UTC', () => {
    expect(describeTrigger({ type: 'cron', expression: '0 9 * * *' }, 'UTC')).toBe(
      'every day at 9am',
    );
  });

  it('qualifies the raw-expression fallback too', () => {
    expect(describeTrigger({ type: 'cron', expression: 'x 8 y * *' }, 'Europe/London')).toBe(
      'cron \u00b7 x 8 y * * \u00b7 UTC',
    );
  });

  it('qualifies an interval label the same way', () => {
    expect(describeTrigger({ type: 'cron', expression: '*/5 * * * *' }, 'Europe/London')).toBe(
      'every 5 minutes \u00b7 UTC',
    );
  });

  it('leaves non-cron triggers untouched whatever the viewer zone', () => {
    expect(
      describeTrigger(
        { type: 'webhook', check: { type: 'none' }, preset: 'github' },
        'America/New_York',
      ),
    ).toBe('GitHub event');
  });

  it('defaults the viewer zone to this runtime when none is passed', () => {
    // The box running this suite is UTC, so a UTC job needs no label and a
    // London one does — proving the default is read, not hardcoded.
    expect(describeTrigger({ type: 'cron', expression: '0 9 * * *' })).toBe('every day at 9am');
    expect(
      describeTrigger({ type: 'cron', expression: '0 9 * * *', timezone: 'Europe/London' }),
    ).toBe('every day at 9am \u00b7 Europe/London');
  });
});

describe('describeTrigger — follows', () => {
  it('says whether failures count', () => {
    expect(describeTrigger({ type: 'follows', jobId: 'j_a' })).toBe('After another job succeeds');
    expect(describeTrigger({ type: 'follows', jobId: 'j_a', on: 'any' })).toBe(
      'After another job runs',
    );
  });
});
