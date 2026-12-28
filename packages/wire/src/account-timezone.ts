// The account's time zone (spec/01 § Settings, `SharedSettings.timezone`): the
// one zone every time an agent or the voice is shown is told in, and the one a
// surface offers to change when its own device is somewhere else.

import { assertValidTimeZone } from './cron-tz.js';
import { TIME_ZONES } from './time-zones.js';
import { zoneFormatter } from './zoneFormatter.js';

const wallClock = zoneFormatter('en-CA', {
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** What a surface does about its device zone against the account's setting. */
export type TimeZoneAction =
  /** No zone is set yet: this surface sets its own, silently. */
  | { kind: 'set'; zone: string }
  /** The device is elsewhere, and the user has not already said "Not now" for this zone. */
  | { kind: 'offer'; zone: string }
  | { kind: 'none' };

/**
 * `setting` is the account's zone ('' when none is set), `device` the zone this
 * surface is in, `dismissed` the zone the user last answered "Not now" to on
 * this surface (null when never). "Not now" holds for that zone until the
 * device moves to another.
 */
export function timeZoneAction(
  setting: string,
  device: string,
  dismissed: string | null,
): TimeZoneAction {
  if (setting === '') return { kind: 'set', zone: device };
  if (setting === device || dismissed === device) return { kind: 'none' };
  return { kind: 'offer', zone: device };
}

/** The sentence the offer says: "Your phone is on Europe/Paris. Use that for Patch?". */
export function timeZoneOfferText(deviceName: string, zone: string): string {
  return `Your ${deviceName} is on ${zone}. Use that for Patch?`;
}

/** The wall clock `tz` shows at `at`: its calendar day (YYYY-MM-DD) and `HH:MM`. */
export function wallClockIn(at: number, tz: string): { day: string; time: string } {
  assertValidTimeZone(tz);
  const parts = wallClock(tz).formatToParts(new Date(at));
  const get = (t: string): string => parts.find((p) => p.type === t)!.value;
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

/** The zones a picker offers: the fixed list, plus `current` when it is not among them. */
export function timeZoneChoices(current: string): string[] {
  return current === '' || TIME_ZONES.includes(current)
    ? [...TIME_ZONES]
    : [...TIME_ZONES, current].sort();
}
