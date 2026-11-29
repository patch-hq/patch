// TimeZoneOffer — the account's time zone (`SharedSettings.timezone`) against
// this device's. With none set, this surface sets its own; when the device is
// somewhere else it offers to switch (spec/14 § Time zone). "Not now" is
// remembered for that zone on this device and asked again only if the zone
// changes again.

import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { runtimeTimeZone, timeZoneAction, timeZoneOfferText } from '@patch/wire';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { patchShared } from '../routes/settings/sharedWrite.js';

const NOT_NOW_KEY = 'patch.timezone.notNow';

export function TimeZoneOffer(): JSX.Element | null {
  const loaded = usePreferencesStore((s) => s.loaded);
  const setting = usePreferencesStore((s) => s.preferences.timezone);
  const [dismissed, setDismissed] = useState<string | null>(() =>
    window.localStorage.getItem(NOT_NOW_KEY),
  );
  const device = runtimeTimeZone();
  const action = loaded ? timeZoneAction(setting, device, dismissed) : { kind: 'none' as const };

  useEffect(() => {
    if (action.kind === 'set') void patchShared('time zone', { timezone: action.zone });
  }, [action.kind, device]);

  if (action.kind !== 'offer') return null;
  return (
    <div className="tz-offer" data-testid="timezone-offer" role="dialog" aria-label="time zone">
      <p>{timeZoneOfferText('computer', action.zone)}</p>
      <div className="tz-offer-buttons">
        <button
          type="button"
          className="set-btn"
          data-testid="timezone-offer-update"
          onClick={() => void patchShared('time zone', { timezone: action.zone })}
        >
          Update
        </button>
        <button
          type="button"
          className="set-btn"
          data-testid="timezone-offer-not-now"
          onClick={() => {
            window.localStorage.setItem(NOT_NOW_KEY, action.zone);
            setDismissed(action.zone);
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
