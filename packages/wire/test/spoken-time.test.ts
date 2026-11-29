// spec/07 § Times in what the voice and the Manager read: the one formatter,
// in the account's zone, naming it.

import { describe, it, expect } from 'vitest';
import {
  relativeWords,
  spokenClock,
  spokenNow,
  spokenTime,
  withSpokenTimes,
  timeZoneAction,
  timeZoneOfferText,
  DEFAULT_SHARED_SETTINGS,
  SharedSettingsPatch,
} from '../src/index.js';

// Sunday 29 November 2026, 08:23 in London (UTC+0 in winter).
const NOW = Date.UTC(2026, 10, 29, 8, 23);
const MIN = 60_000;
const HOUR = 60 * MIN;
const LONDON = 'Europe/London';

describe('spokenTime', () => {
  it('today: the clock time, the zone and how long ago', () => {
    expect(spokenTime(NOW - 9 * MIN, NOW, LONDON)).toBe('08:14 GMT, 9 min ago');
    expect(spokenTime(NOW - 20_000, NOW, LONDON)).toBe('08:22 GMT, just now');
  });

  it('another day: the day comes with the time', () => {
    expect(spokenTime(NOW - 26 * HOUR, NOW, LONDON)).toBe(
      'Saturday 28 November 06:23 GMT, 26 h ago',
    );
    expect(spokenTime(NOW - 5 * 24 * HOUR, NOW, LONDON)).toBe(
      'Tuesday 24 November 08:23 GMT, 5 days ago',
    );
  });

  it('another year: the year is said', () => {
    expect(spokenClock(Date.UTC(2025, 11, 31, 23, 5), NOW, LONDON)).toBe(
      'Wednesday 31 December 2025 23:05 GMT',
    );
  });

  it('is told in the zone it is given, with the day and the zone name taken from it', () => {
    // 23:30 UTC on 28 Nov is already the 29th in Auckland (UTC+13).
    const at = Date.UTC(2026, 10, 28, 23, 30);
    expect(spokenClock(at, NOW, 'Pacific/Auckland')).toBe('12:30 GMT+13');
    expect(spokenClock(at, NOW, LONDON)).toBe('Saturday 28 November 23:30 GMT');
    // Summer time names itself.
    const summer = Date.UTC(2026, 6, 1, 11, 0);
    expect(spokenClock(summer, summer, LONDON)).toBe('12:00 BST');
    expect(spokenClock(summer, summer, 'Europe/Paris')).toBe('13:00 CEST');
  });

  it('refuses a zone it cannot resolve instead of guessing one', () => {
    expect(() => spokenTime(NOW, NOW, '')).toThrow(/invalid IANA timezone/);
    expect(() => spokenNow(NOW, 'Mars/Olympus')).toThrow(/invalid IANA timezone/);
  });

  it('a time ahead reads as ahead', () => {
    expect(relativeWords(-5 * MIN)).toBe('in 5 min');
    expect(spokenTime(NOW + 2 * HOUR, NOW, LONDON)).toBe('10:23 GMT, in 2 h');
  });

  it('now carries its day and zone', () => {
    expect(spokenNow(NOW, LONDON)).toBe('Sunday 29 November 08:23 GMT');
  });
});

describe('withSpokenTimes', () => {
  it('adds a spoken sibling beside every moment, at any depth, and leaves the rest alone', () => {
    const out = withSpokenTimes(
      {
        chat_state: {
          lastUpdated: NOW - 9 * MIN,
          lastMessages: [{ role: 'user', content: 'hi', seq: 1, ts: NOW - 2 * HOUR }],
        },
        events: [{ seq: 2, createdAt: NOW - 26 * HOUR }, { seq: 3 }],
        note: 12,
      },
      NOW,
      LONDON,
    );
    expect(out).toEqual({
      chat_state: {
        lastUpdated: NOW - 9 * MIN,
        lastUpdatedSpoken: '08:14 GMT, 9 min ago',
        lastMessages: [
          {
            role: 'user',
            content: 'hi',
            seq: 1,
            ts: NOW - 2 * HOUR,
            tsSpoken: '06:23 GMT, 2 h ago',
          },
        ],
      },
      events: [
        {
          seq: 2,
          createdAt: NOW - 26 * HOUR,
          createdAtSpoken: 'Saturday 28 November 06:23 GMT, 26 h ago',
        },
        { seq: 3 },
      ],
      note: 12,
    });
  });

  it('a missing time (null) gets no spoken form', () => {
    expect(withSpokenTimes({ ts: null }, NOW, LONDON)).toEqual({ ts: null });
  });
});

describe('the account timezone setting', () => {
  it('starts unset, accepts an IANA zone and refuses anything else', () => {
    expect(DEFAULT_SHARED_SETTINGS.timezone).toBe('');
    expect(SharedSettingsPatch.safeParse({ timezone: 'Europe/Paris' }).success).toBe(true);
    expect(SharedSettingsPatch.safeParse({ timezone: '+01:00' }).success).toBe(false);
    expect(SharedSettingsPatch.safeParse({ timezone: 'Nowhere/Land' }).success).toBe(false);
  });
});

describe('timeZoneAction', () => {
  it('first run: no setting means the surface sets its own', () => {
    expect(timeZoneAction('', 'Europe/London', null)).toEqual({
      kind: 'set',
      zone: 'Europe/London',
    });
  });

  it('a device in the account zone has nothing to offer', () => {
    expect(timeZoneAction('Europe/London', 'Europe/London', null)).toEqual({ kind: 'none' });
  });

  it('a device elsewhere offers its zone', () => {
    expect(timeZoneAction('Europe/London', 'Europe/Paris', null)).toEqual({
      kind: 'offer',
      zone: 'Europe/Paris',
    });
    expect(timeZoneOfferText('phone', 'Europe/Paris')).toBe(
      'Your phone is on Europe/Paris. Use that for Patch?',
    );
  });

  it('"Not now" holds for that zone until the device moves to another', () => {
    expect(timeZoneAction('Europe/London', 'Europe/Paris', 'Europe/Paris')).toEqual({
      kind: 'none',
    });
    expect(timeZoneAction('Europe/London', 'Asia/Tokyo', 'Europe/Paris')).toEqual({
      kind: 'offer',
      zone: 'Asia/Tokyo',
    });
  });
});
