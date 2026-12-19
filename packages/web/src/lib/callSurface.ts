// This surface's place among the calls (spec/07 § A call is a record), and its pause-when-quiet clock.

import { CallSurface, QuietPause } from '@patch/wire/call-controller';
import { getDesktopBridge } from './desktopBridge.js';
import { callClock } from './callClock.js';
import { callCommands } from './callCommands.js';
import { decodeSurfaceClaims } from './credential.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';

/** The id the server knows this surface by: it is in the credential, so it survives a reload and a restart. */
export function mySurfaceId(): string | null {
  return decodeSurfaceClaims()?.surfaceId ?? null;
}

export const callSurface = new CallSurface({
  surfaceId: mySurfaceId,
  // The desktop app's window signs in as a web surface; the server names it the desktop app
  // from its shell version, and so does it here (spec/07 § Surface names).
  surfaceKind: () =>
    getDesktopBridge()?.shellVersion ? 'desktop' : (decodeSurfaceClaims()?.surfaceKind ?? null),
  store: () => useVoiceStore.getState(),
  commands: { request: (request) => callCommands.request(request) },
});

export const quiet = new QuietPause({
  clock: callClock,
  minutes: () => usePreferencesStore.getState().preferences.pauseWhenQuietMinutes,
  counts: () => {
    const call = useVoiceStore.getState().call;
    return call !== null && call.paused === null && call.mode === 'call';
  },
  speaking: () => useVoiceStore.getState().call?.agentSpeaking === true,
  pause: () => void callSurface.pause('quiet'),
});
