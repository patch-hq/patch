// Whether a voice device or screen trusts everyone who speaks to it (spec/16 §
// Who is speaking). Off, a voice it does not recognise is a guest.

import type { JSX } from 'react';
import { saveSettings, usePreference } from '@patch/client';
import { SHARED_DEVICE_ACCESS_LINE, sharedDeviceAccess } from '@patch/wire/audio';
import { Toggle } from '../../components/Toggle.js';
import { Row } from './ui.js';

export function VoiceTrustRow({ surfaceId }: { surfaceId: string }): JSX.Element {
  const prefs = usePreference((p) => p);
  const access = sharedDeviceAccess(prefs, surfaceId);
  const others = prefs.voiceTrustedDevices.filter((id) => id !== surfaceId);
  return (
    <Row
      title="Trust everyone who speaks to it"
      sub={SHARED_DEVICE_ACCESS_LINE[access]}
      testid={`device-trust-row-${surfaceId}`}
    >
      <Toggle
        ariaLabel="Trust everyone who speaks to it"
        testid={`device-trust-${surfaceId}`}
        checked={access === 'trusted'}
        onChange={(on) =>
          void saveSettings('voice device trust', {
            voiceTrustedDevices: on ? [...others, surfaceId] : others,
          })
        }
      />
    </Row>
  );
}
