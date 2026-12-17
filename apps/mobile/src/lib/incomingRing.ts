// An agent's call rings on this phone as a native incoming call (spec/15 § Incoming
// call). The ring itself is native (VoiceAudioService, RingNotification,
// IncomingCallActivity) so it rings with Patch closed; this is the app's side of it:
//
// - A ring the host's records show for this phone (voiceStore `incomingCall`) is
//   handed to the native ringer, which rings once however many ways it arrives;
//   when the records stop showing it (answered elsewhere, declined, rung out) the
//   native ring is stopped. A call answered on its own (Answer automatically in
//   hands-free) never rings: it is answered here.
// - Answer and Decline come back from the native ring. Answer starts the call on
//   the chat, answering the ring, and the ring's own Telecom call carries it; an
//   answer made before this JS was running is asked for when it starts. Decline
//   ends the ring for every device.
// - A decline made with no JS running is sent by the `PatchCallDecline` background
//   task over REST (callDecline.ts).
// The native module, and asking to ring full screen, are in ringModule.ts.

import { NativeEventEmitter } from 'react-native';
import { useChatStore } from '../stores/chatStore';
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

/** The last call answered on its own: it can arrive over the connection and as a push, and is answered once. */
let autoAnswered: string | null = null;

/**
 * Answer an agent's call on its own, in hands-free (Answer automatically in
 * hands-free, spec/07 § Agent-initiated voice): it never rings.
 */
export function answerOnItsOwn(call: Pick<IncomingCall, 'callId' | 'chatId' | 'message'>): void {
  if (autoAnswered === call.callId) return;
  autoAnswered = call.callId;
  startVoiceCall(call.chatId, 'hands-free', {
    answers: call.callId,
    ...(call.message !== undefined ? { callReason: call.message } : {}),
  });
}

/** Ring natively for `call`, or answer it on its own when it says to. */
function ringFor(mod: RingModule, call: IncomingCall): void {
  if (call.autoAnswer === true) {
    answerOnItsOwn(call);
    return;
  }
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

/**
 * Bring the ring and the store together for the app's life. Returns the
 * unsubscribe. A ring answered before this ran is answered now.
 */
export function startIncomingRing(): () => void {
  const mod = ringModule();
  if (mod === null) return () => undefined;
  const offStore = useVoiceStore.subscribe((st, prev) => {
    const now = st.incomingCall;
    const was = prev.incomingCall;
    if (now?.callId === was?.callId) return;
    if (was !== null && was.autoAnswer !== true) {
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
  return () => {
    offStore();
    offEvents.remove();
  };
}
