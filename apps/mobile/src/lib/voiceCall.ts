// What every call button does (spec/07 § A call is a record): ask the call's host
// to start one, and follow its record. This phone holds the line of the calls the
// host gives it: the shared controller dials them (callDriver.ts), and everything
// the phone shows for one — strip, notification, sounds — follows the store.

import { errorCopy } from '@patch/wire';
import type { AudioSessionMode } from '@patch/wire/audio';
import { setLaunch } from './callDriver';
import { callInTheWay, callSurface } from './callSurface';
import { openCallService } from './callService';
import { startDirectCall } from './directCall';
import { addressWordOrNull, voiceAgentOrNull } from './preferences';
import { callEngineLabel } from './voiceEngine';
import { ensureVoiceReady } from './voiceReadiness';
import { useChatStore } from '../stores/chatStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';

export { sendVideoFrame } from './callLine';
export {
  endRemoteCall,
  endVoiceCall,
  pauseVoiceCall,
  resumeVoiceCall,
  retryVoiceCall,
  setCallMode,
  setCallMuted,
  selectCallOutput,
  switchCallHere,
} from './callControls';

/**
 * Open a sustained call on `chatId`.
 *
 * `mode` (spec/07 § Session modes) is what it opens in: `call` answers
 * everything you say; `hands-free` leaves the line open — it never ends itself
 * on silence, and only an addressed utterance is a turn. Both are the SAME
 * session; `setCallMode` flips between them without tearing anything down.
 */
export function startVoiceCall(
  chatId: string,
  mode: AudioSessionMode = 'call',
  opts: {
    /** Why the agent rang, on a call answering its `patch_call`: the voice opens with it. */
    callReason?: string;
    /** Run once, when the line first goes live. */
    onLive?: () => void;
    /** Answers the call ringing with this id, rather than placing one. */
    answers?: string;
  } = {},
): void {
  // A call stays on the chat it was started on, wherever the user goes.
  if (callInTheWay()) return;
  // spec/07 § Readiness — checked before dialling: a missing key or engine is an
  // invitation to set it up, not a call that fails.
  if (
    !ensureVoiceReady(
      { feature: 'call', surface: mode === 'hands-free' ? 'hands-free' : 'call' },
      useChatStore.getState().chats[chatId]?.hostId,
    )
  ) {
    return;
  }
  const store = useVoiceStore.getState();
  store.setCallMode(mode);
  store.setCallPlacing(true);
  store.setCallAddressWord(addressWordOrNull());
  store.setCallEngine(callEngineLabel(voiceAgentOrNull()));
  openCallService(chatId);
  setLaunch(opts);
  callSurface.request(
    opts.answers === undefined
      ? { op: 'start', chatId, kind: 'agent' }
      : { op: 'accept', callId: opts.answers },
  );
}

/**
 * What every call button does: start a call on `chatId` the way the account's
 * `callMode` says (spec/07 § Two kinds of call). Hands-free, a call an agent
 * places and taking a call over are voice agent calls and use `startVoiceCall`.
 */
export async function startCall(chatId: string): Promise<void> {
  // A call live on another chat comes here instead of nothing happening (spec/07 § A call stays on its chat).
  if (callSurface.switchTo(chatId)) return;
  const prefs = useSettingsStore.getState().data?.preferences;
  if (!prefs) {
    useUiStore.getState().pushError(errorCopy.title('settingsNotLoadedYet'));
    return;
  }
  if (prefs.callMode === 'direct') return startDirectCall(chatId, { onPlaced: openCallService });
  startVoiceCall(chatId);
}
