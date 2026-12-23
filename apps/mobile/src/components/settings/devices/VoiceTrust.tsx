// Whether a voice device or screen trusts everyone who speaks to it (spec/16 §
// Who is speaking). Off, a voice it does not recognise is a guest.

import { saveSettings, usePreference } from '@patch/client';
import { SHARED_DEVICE_ACCESS_LINE, sharedDeviceAccess } from '@patch/wire/audio';
import React from 'react';
import { ToggleRow } from '../ui';

export function VoiceTrustRow({ surfaceId }: { surfaceId: string }): React.ReactElement {
  const prefs = usePreference((p) => p);
  const access = sharedDeviceAccess(prefs, surfaceId);
  const others = prefs.voiceTrustedDevices.filter((id) => id !== surfaceId);
  return (
    <ToggleRow
      label="Trust everyone who speaks to it"
      subtitle={SHARED_DEVICE_ACCESS_LINE[access]}
      testID={`device-trust-${surfaceId}`}
      value={access === 'trusted'}
      onChange={(on) =>
        void saveSettings('Voice device trust', {
          voiceTrustedDevices: on ? [...others, surfaceId] : others,
        })
      }
    />
  );
}
