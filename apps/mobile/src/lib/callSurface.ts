// This phone's place among the calls (spec/07 § A call is a record), and its pause-when-quiet clock.

import { CallSurface, QuietPause } from '@patch/wire/call-controller';
import { callCommands } from './callCommands';
import { decodeSurfaceClaims } from './credential';
import { pauseWhenQuietMinutes } from './preferences';
import { nativeCallClock } from './callTransport';
import { useVoiceStore } from '../stores/voiceStore';

/** The id the server knows this phone by: it is in the credential, so it survives a restart. */
export function mySurfaceId(): string | null {
  return decodeSurfaceClaims()?.surfaceId ?? null;
}

export const callSurface = new CallSurface({
  surfaceId: mySurfaceId,
  surfaceKind: () => 'mobile',
  store: () => useVoiceStore.getState(),
  commands: { request: (request) => callCommands.request(request) },
});

export const quiet = new QuietPause({
  clock: nativeCallClock,
  minutes: () => pauseWhenQuietMinutes(),
  counts: () => {
    const st = useVoiceStore.getState();
    return st.activeSession !== null && st.callPaused === null && st.callMode === 'call';
  },
  speaking: () => useVoiceStore.getState().callPhase === 'speaking',
  pause: () => void callSurface.pause('quiet'),
});

/** Whether a live call stops a new one; a paused call holds no line, so a new call replaces it. */
export function callInTheWay(): boolean {
  if (callSurface.held()?.state === 'paused') {
    callSurface.endHeld();
    return false;
  }
  return useVoiceStore.getState().activeSession !== null;
}
