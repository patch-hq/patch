// The dictation engine this device runs on (spec/07 § Dictation engines): its
// own choice in `deviceDictation`, else the engine set for its kind.

import type { DictationEngine } from '@patch/wire/audio';
import type { Open, SharedSettings } from '@patch/wire';
import { decodeSurfaceClaims } from './credential.js';

// Open: chosen on a newer build, it can be an engine this one does not know.
// Readiness then says to update the app; the host refuses to run it.
export function ownDictationEngine(
  prefs: Pick<SharedSettings, 'voiceConfig' | 'deviceDictation'>,
): Open<DictationEngine> {
  const own = decodeSurfaceClaims()?.surfaceId;
  return (
    (own !== undefined ? prefs.deviceDictation?.[own] : undefined) ??
    prefs.voiceConfig.dictation.computer
  );
}
