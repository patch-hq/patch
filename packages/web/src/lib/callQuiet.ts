// Pause when quiet (Settings → Voice calls; spec/07 § Pause): a live call in which
// nothing has been said by either side for that long pauses. Every word heard or
// spoken re-arms it. Hands-free is left alone — it is a line left open on purpose
// and never ends itself on silence (spec/07 § Session modes).

import { callClock } from './callClock.js';
import { callCommands } from './callCommands.js';
import { heldCall } from './callSurface.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';

// On the call's clock: a quiet call is usually one in a tab nobody is looking at.
let quietTimer: unknown = null;

export function clearQuietTimer(): void {
  if (quietTimer !== null) callClock.clearTimeout(quietTimer);
  quietTimer = null;
}

/** Something was said on the call (or it just went live): start the quiet clock again. */
export function heardSomething(): void {
  clearQuietTimer();
  const minutes = usePreferencesStore.getState().preferences.pauseWhenQuietMinutes;
  const call = useVoiceStore.getState().call;
  if (minutes === 0 || call === null || call.paused !== null || call.mode !== 'call') return;
  quietTimer = callClock.setTimeout(() => {
    quietTimer = null;
    // A reply still playing is not silence; look again once it has finished.
    if (useVoiceStore.getState().call?.agentSpeaking === true) {
      heardSomething();
      return;
    }
    const held = heldCall();
    if (held !== undefined)
      callCommands.request({ op: 'pause', callId: held.callId, pauseReason: 'quiet' });
  }, minutes * 60_000);
}
