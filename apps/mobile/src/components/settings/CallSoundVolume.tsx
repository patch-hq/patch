// Settings → Voice calls → Call sounds: how loud the sounds a call makes play (spec/07 § Call
// sounds). Letting go of the slider plays a sample at the new level.

import { usePreference } from '@patch/client';
import React from 'react';
import { CALL_SOUND_VOLUME_SLIDER } from '@patch/wire';
import { playCallSound } from '../../lib/callSounds';
import { Row } from '../ui/Row';
import { SoundSlider } from './rows/SoundSlider';
import { saveSettings } from '@patch/client';

export function CallSoundVolume(): React.ReactElement {
  const volume = usePreference((p) => p.callSoundVolume);
  return (
    <Row title={CALL_SOUND_VOLUME_SLIDER.label} stack>
      <SoundSlider
        control={CALL_SOUND_VOLUME_SLIDER}
        value={volume}
        disabled={false}
        testID="call-sound-volume"
        onCommit={(n) =>
          void saveSettings('Call sound volume', { callSoundVolume: n }).then((saved) => {
            if (saved) void playCallSound('connected');
          })
        }
      />
    </Row>
  );
}
