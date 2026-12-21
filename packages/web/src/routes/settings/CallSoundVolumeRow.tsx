// Settings → Voice calls → Call → Call sounds: how loud the sounds a call makes
// play (spec/07 § Call sounds). Letting go of the slider plays a sample at the
// new level.

import { usePreference } from '@patch/client';
import type { JSX } from 'react';
import { CALL_SOUND_VOLUME_SLIDER as SLIDER } from '@patch/wire';
import { playCallSound } from '../../lib/callSound.js';
import { Row } from './ui.js';
import { patchShared } from './sharedWrite.js';
import { SoundSlider, sliderText } from './VoiceAgentGroup.js';

export function CallSoundVolumeRow(): JSX.Element {
  const volume = usePreference((p) => p.callSoundVolume);
  return (
    <Row
      title={SLIDER.label}
      sub="Connecting, agent thinking, agent working and the rest. Release the slider to hear it."
      testid="call-sound-volume-row"
    >
      <SoundSlider
        label={SLIDER.label}
        value={volume}
        min={SLIDER.min}
        max={SLIDER.max}
        step={SLIDER.step}
        format={(n) => sliderText(SLIDER, n)}
        testid="call-sound-volume"
        onCommit={(next) =>
          void patchShared('call sound volume', { callSoundVolume: next }).then((saved) => {
            if (saved) playCallSound('connected');
          })
        }
      />
    </Row>
  );
}
