// Account settings as the server's own features read them (spec/01 §
// Settings). The store is `SharedSettingsService`; this is the account's zone and
// the defaults.

import { DEFAULT_SHARED_SETTINGS, type SharedSettings } from '@patch/wire';

export type AccountSettings = SharedSettings;
export const DEFAULT_SETTINGS: AccountSettings = DEFAULT_SHARED_SETTINGS;

/** The account's zone, which the server reads every wall-clock setting in; refuses while none is set. */
export function accountZone(settings: AccountSettings): string {
  if (settings.timezone === '') {
    throw new Error(
      'The account time zone is not set. Set it in Settings → Account, or `patch settings set timezone <zone>`.',
    );
  }
  return settings.timezone;
}
