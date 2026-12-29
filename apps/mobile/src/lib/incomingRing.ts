// An agent's call rings on this phone as a native incoming call (spec/15 § Incoming
// call). The ring itself is native (VoiceAudioService, RingNotification,
// IncomingCallActivity) so it rings with Patch closed; this is the app's side of it:
//
// - A ring the host's records show for this phone (voiceStore `incomingCall`) is
//   handed to the native ringer, which rings once per call. Nothing else rings: a
//   call push only wakes the link the records come over (callWake.ts). When the
//   records stop showing it (answered elsewhere, declined, rung out) the native
//   ring is stopped. A call answered on its own never rings: it is answered here,
//   when the record says to and this phone's own copy of the account's setting
//   (Answer automatically in hands-free) is on. A host writes the record, and
//   does not alone decide that this phone's microphone opens. Android opens none for
//   an app that is not on screen, so there the call rings.
// - Answer and Decline come back from the native ring. Answer starts the call on
//   the chat, answering the ring, and the ring's own Telecom call carries it; an
//   answer made before this JS was running is asked for when it starts. Decline
//   ends the ring for every device.
// The native module, and asking to ring full screen, are in ringModule.ts.

import { AppState, NativeEventEmitter } from 'react-native';
import { useChatStore, usePreferencesStore } from '@patch/client';
import { useVoiceStore, type IncomingCall } from '../stores/voiceStore';
import { callChatName } from './callStatus';
import { callSurface } from './callSurface';
import { ringModule, type RingModule } from './ringModule';
import { startVoiceCall } from './voiceCall';

/** What the native ring says the user did. */
export interface RingAction {
  action: 'answer' | 'decline';
  callId: string;
  chatId: string;
  title: string;
  reason?: string;
}

function reportError(what: string, e: unknown): void {
  console.error(`incoming call: ${what}:`, (e as Error).message);
}

/** Answer the ring: the call opens on its chat, answering the host's ringing call. */
export function answerRing(a: Pick<RingAction, 'callId' | 'chatId' | 'reason'>): void {
  startVoiceCall(a.chatId, 'call', {
    answers: a.callId,
    ...(a.reason !== undefined ? { callReason: a.reason } : {}),
  });
}

function onRingAction(a: RingAction): void {
  if (a.action === 'answer') answerRing(a);
  else callSurface.decline(a.callId);
}

/**
 * Answer an agent's call on its own, in hands-free (Answer automatically in
 * hands-free, spec/07 § Agent-initiated voice): it never rings.
 */
function answerOnItsOwn(call: IncomingCall): void {
  startVoiceCall(call.chatId, 'hands-free', {
    answers: call.callId,
    ...(call.message !== undefined ? { callReason: call.message } : {}),
  });
}

/** The call the native ringer was handed, until it is told to stop. */
let ringing: string | null = null;

/** Ring natively for `call`, or, on screen, answer it on its own when it and this phone's setting both say to. */
function ringFor(mod: RingModule, call: IncomingCall): void {
  const { preferences } = usePreferencesStore.getState();
  const onScreen = AppState.currentState === 'active';
  if (onScreen && call.autoAnswer === true && preferences?.agentCallAutoAnswer === true) {
    answerOnItsOwn(call);
    return;
  }
  ringing = call.callId;
  const row = useChatStore.getState().chats[call.chatId];
  mod
    .ring({
      callId: call.callId,
      chatId: call.chatId,
      title: callChatName(call.chatId, row),
      ...(call.message !== undefined ? { reason: call.message } : {}),
    })
    .catch((e: unknown) => reportError('could not ring', e));
}

/** Takes the running bridge down; null while there is none. */
let stop: (() => void) | null = null;

/**
 * Bring the ring and the store together until `stopIncomingRing`; already running,
 * this does nothing. A call already ringing in the records rings, and a ring answered
 * before this ran is answered now.
 */
export function startIncomingRing(): void {
  if (stop !== null) return;
  const mod = ringModule();
  if (mod === null) return;
  const offStore = useVoiceStore.subscribe((st, prev) => {
    const now = st.incomingCall;
    const was = prev.incomingCall;
    if (now?.callId === was?.callId) return;
    if (was !== null && was.callId === ringing) {
      ringing = null;
      mod.endRing(was.callId).catch((e: unknown) => reportError('could not stop the ring', e));
    }
    if (now !== null) ringFor(mod, now);
  });
  const events = new NativeEventEmitter(mod as never);
  const offEvents = events.addListener('PatchIncomingCall', (a) => onRingAction(a as RingAction));
  mod
    .answeredRing()
    .then((a) => {
      if (a !== null) answerRing(a);
    })
    .catch((e: unknown) => reportError('could not read an answered ring', e));
  const already = useVoiceStore.getState().incomingCall;
  if (already !== null) ringFor(mod, already);
  stop = () => {
    offStore();
    offEvents.remove();
  };
}

export function stopIncomingRing(): void {
  stop?.();
  stop = null;
}
