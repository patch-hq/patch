// What the user does to the call they hold (spec/07 § A call is a record): mute,
// mode, speaker, and the commands that end, pause, resume or move it. A command
// changes the call by the host's record of it; this phone then follows the record.

import { errorCopy } from '@patch/wire';
import type { AudioSessionMode } from '@patch/wire/audio';
import { callCommands } from './callCommands';
import { endHeldCall, heldCall } from './callSurface';
import { clearQuietTimer, heardSomething } from './callQuiet';
import { playCallSound } from './callSounds';
import { setDirectCallMuted } from './directCall';
import { setCallSpeaker } from './voiceAudioService';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore, type PauseReason } from '../stores/voiceStore';

/** Hang up: asked of the host, and gone from the strip at once. */
export function endVoiceCall(): void {
  const st = useVoiceStore.getState();
  const hangUp = st.activeSession !== null && st.callError === null;
  // The line closes first, so no more of the reply queued on the phone is heard.
  endHeldCall();
  if (hangUp) void playCallSound('ended');
}

/** Mute (or unmute) the open session, keeping the notification in step. */
export function setCallMuted(muted: boolean): void {
  const store = useVoiceStore.getState();
  if (!store.activeSession) return;
  store.setMuted(muted);
  setDirectCallMuted(muted);
}

/**
 * Flip the open session between its two modes (spec/07 § Session modes). One
 * session, two policies — nothing is torn down or reopened; the line tells the
 * host (callLine.ts) and the notification follows the store.
 */
export function setCallMode(next: AudioSessionMode): void {
  const store = useVoiceStore.getState();
  if (!store.activeSession) return;
  if (store.callMode === next) return;
  store.setCallMode(next);
  heardSomething();
}

/**
 * The speakerphone button (spec/07 § The call is a phone call): ask Android to
 * move the call between earpiece and speaker. The button shows what Android
 * reports afterwards (`route:` events), not what was asked, so a refusal leaves
 * it as it was and says so. A headset is the route while one is connected: the
 * button is not offered then.
 */
export function toggleCallSpeaker(): void {
  const st = useVoiceStore.getState();
  if (!st.activeSession || (st.callRoute !== 'earpiece' && st.callRoute !== 'speaker')) return;
  setCallSpeaker(st.callRoute === 'earpiece').catch((e: Error) => {
    useUiStore.getState().pushError(errorCopy.title('callNotStarted'), { detail: e.message });
  });
}

/**
 * Pause the call (spec/07 § Pause): a soft hang-up. The line closes, so nothing
 * listens and nothing is billed, but the call stays in the chat and the
 * foreground service stays up, which is what lets headphones going back in
 * resume it from the background.
 */
export function pauseVoiceCall(reason: PauseReason = 'button'): void {
  const held = heldCall();
  if (held === undefined || held.state === 'paused') return;
  clearQuietTimer();
  void playCallSound('paused');
  callCommands.request({ op: 'pause', callId: held.callId, pauseReason: reason });
}

/** Resume a paused call: the host puts it back to connecting, and the line is dialled afresh. */
export function resumeVoiceCall(): void {
  const held = heldCall();
  if (held?.state === 'paused') callCommands.request({ op: 'resume', callId: held.callId });
}

/** Try a failed call again: it is paused on the host, so this is a resume. */
export function retryVoiceCall(): void {
  useVoiceStore.getState().setError(null);
  resumeVoiceCall();
}

/** Move the call another device holds here. */
export function switchCallHere(callId: string): void {
  callCommands.request({ op: 'move', callId });
}

/** End a call another device holds. */
export function endRemoteCall(callId: string): void {
  callCommands.request({ op: 'end', callId });
}
