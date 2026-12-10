// Pause when quiet (Settings → Voice calls; spec/07 § Pause): a live call in which
// nothing has been said by either side for that long pauses. Every word heard or
// spoken restarts the clock. Hands-free is left alone: it is a line left open on
// purpose and never ends itself on silence.

import { callCommands } from './callCommands';
import { heldCall } from './callSurface';
import { pauseWhenQuietMinutes } from './preferences';
import { nativeCallClock } from './callTransport';
import { useVoiceStore } from '../stores/voiceStore';

// On the call's native clock: the phone is usually locked when the call goes quiet.
let quietTimer: unknown = null;

export function clearQuietTimer(): void {
  if (quietTimer !== null) nativeCallClock.clearTimeout(quietTimer);
  quietTimer = null;
}

export function heardSomething(): void {
  clearQuietTimer();
  const minutes = pauseWhenQuietMinutes();
  const st = useVoiceStore.getState();
  if (minutes === 0 || st.activeSession === null || st.callPaused !== null) return;
  if (st.callMode !== 'call') return;
  quietTimer = nativeCallClock.setTimeout(() => {
    quietTimer = null;
    // A reply still playing is not silence; look again once it has finished.
    if (useVoiceStore.getState().callPhase === 'speaking') {
      heardSomething();
      return;
    }
    const held = heldCall();
    if (held !== undefined)
      callCommands.request({ op: 'pause', callId: held.callId, pauseReason: 'quiet' });
  }, minutes * 60_000);
}
