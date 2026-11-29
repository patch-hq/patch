// "Not now" for the time-zone offer (spec/15 § Time zone): the zone the user
// last turned down on this phone, so the same zone is not asked about again
// until the phone is somewhere else.

import { store } from './credential';

const NOT_NOW_KEY = 'patch.timezone.notNow';

export function readNotNow(): string | null {
  return store().getString(NOT_NOW_KEY) ?? null;
}

export function writeNotNow(zone: string): void {
  store().set(NOT_NOW_KEY, zone);
}
