// How loud the sounds a call makes play (spec/07 § Call sounds), as a
// percentage of the loudest they are rendered at. One description, so Settings
// on web, desktop and the phone draw the same slider.

import type { SliderControl } from './voiceEngines.js';

export const CALL_SOUND_VOLUME_MIN = 0;
export const CALL_SOUND_VOLUME_MAX = 100;
/** The level the sounds had before there was a setting. */
export const CALL_SOUND_VOLUME_DEFAULT = 33;

export const CALL_SOUND_VOLUME_SLIDER: SliderControl = {
  kind: 'slider',
  key: 'callSoundVolume',
  label: 'Call sounds',
  default: CALL_SOUND_VOLUME_DEFAULT,
  min: CALL_SOUND_VOLUME_MIN,
  max: CALL_SOUND_VOLUME_MAX,
  step: 1,
  suffix: '%',
  minLabel: 'Off',
};
