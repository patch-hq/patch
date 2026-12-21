// The account's time zone (`SharedSettings.timezone`) against this phone's.
// With none set, this phone sets its own; when the phone is somewhere else it
// offers to switch (spec/15 § Time zone). "Not now" holds for that zone until it
// changes again.

import { usePreference } from '@patch/client';
import React from 'react';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { runtimeTimeZone, timeZoneAction, timeZoneOfferText } from '@patch/wire';
import { radii, space, typography, useTheme } from '../lib/theme';
import { readNotNow, writeNotNow } from '../lib/timezoneOffer';
import { patchShared } from './settings/sharedWrite';
import { SettingsButton } from './settings/ui';

export function TimeZoneOffer(): React.ReactElement | null {
  const colors = useTheme();
  const insets = useSafeAreaInsets();
  const setting = usePreference((p) => p.timezone);
  const [notNow, setNotNow] = React.useState<string | null>(readNotNow);
  const device = runtimeTimeZone();
  const action = timeZoneAction(setting, device, notNow);

  React.useEffect(() => {
    if (action.kind === 'set') void patchShared('Time zone', { timezone: action.zone });
  }, [action.kind, device]);

  if (action.kind !== 'offer') return null;
  return (
    <View
      testID="timezone-offer"
      style={{
        position: 'absolute',
        left: space.lg,
        right: space.lg,
        // The top, below the status bar: the bottom is the tab bar and the system navigation bar.
        top: insets.top + space.md,
        padding: space.md,
        borderRadius: radii.md,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        zIndex: 20,
        elevation: 6,
      }}
    >
      <Text style={{ color: colors.ink, ...typography.body, marginBottom: space.sm }}>
        {timeZoneOfferText('phone', action.zone)}
      </Text>
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <SettingsButton
          testID="timezone-offer-update"
          label="Update"
          onPress={() => void patchShared('Time zone', { timezone: action.zone })}
        />
        <SettingsButton
          testID="timezone-offer-not-now"
          label="Not now"
          variant="quiet"
          onPress={() => {
            writeNotNow(action.zone);
            setNotNow(action.zone);
          }}
        />
      </View>
    </View>
  );
}
