// react-native-callkeep wrapper. Per spec/15 ## Manager incoming-call UX:
// - chat.call_request arrives via FCM data message OR live WS.
// - We trigger the native ConnectionService UI (full-screen incoming call).
// - On accept → emit chat.call_response { decision: 'accept' } and open the
//   voice-call overlay, opening with the reason the agent rang.
// - Answer automatically in hands-free (spec/07 § Agent-initiated voice): the
//   same call is answered on its own the moment it arrives — through
//   ConnectionService like a tapped answer, so the call runs as a phone call
//   in the background — in hands-free, holding transient audio focus so the
//   playback it pauses resumes when it ends.
// - On decline / 30s timeout → fall through to the in-app inbox (push).
//
// NO FALLBACK: setup() throws if the native module is missing — that means
// the prebuild didn't include the ConnectionService and a release build
// would silently lose Manager calls.

import RNCallKeep from 'react-native-callkeep';
import { getWs } from '../api/ws';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore, type IncomingCall } from '../stores/voiceStore';
import { startVoiceCall } from './voiceCall';
import { errorCopy } from '@patch/wire';

let _initialised = false;
/** callkeep's end reason for a ring that was answered and carries on as the call itself. */
const ANSWERED_ELSEWHERE = 4;
let _activeCallUuid: string | null = null;
/** The ring being shown (or answered on its own), until it is answered or ends. */
let _activeCall: IncomingCall | null = null;

export async function initCallKeep(): Promise<void> {
  if (_initialised) return;
  await RNCallKeep.setup({
    ios: {
      // iOS is built per spec/15 § iOS (CallKit parity pending), but the callkeep type forces a
      // value here. Empty appName is harmless on Android-only builds.
      appName: 'Patch',
    },
    android: {
      alertTitle: 'Patch needs phone-call permission',
      alertDescription: 'So Manager can ring you for urgent decisions.',
      cancelButton: 'Not now',
      okButton: 'OK',
      additionalPermissions: [],
      // SELF-MANAGED ConnectionService (spec/15 § First-launch permission
      // priming). A system-managed phone account throws the user into the
      // Android "Calling accounts" settings screen to enable Patch — the "wrong
      // page" the runtime permission request appeared to open. A self-managed
      // account registers with CAPABILITY_SELF_MANAGED: it does NOT appear in
      // that settings screen and needs no manual enablement, so setup() at
      // startup asks for the runtime grant via the normal dialog only.
      selfManaged: true,
      foregroundService: {
        channelId: 'patch_call_fg',
        channelName: 'Patch voice call',
        notificationTitle: 'Patch is on a call',
      },
    },
  });
  RNCallKeep.setAvailable(true);

  RNCallKeep.addEventListener('answerCall', ({ callUUID }) => {
    const call = _activeCall;
    if (callUUID !== _activeCallUuid || call === null) return;
    try {
      getWs().send({
        type: 'chat.call_response',
        callId: call.callId,
        response: 'accept',
      });
    } catch (e) {
      // Surface the failure: cold-start FCM woke the native UI before WS
      // reconnected. The server reaper times out after 30s; the UI banner
      // tells the user we couldn't ack.
      useUiStore
        .getState()
        .pushError(errorCopy.failed('call response'), { detail: (e as Error).message });
    }
    const auto = call.autoAnswer === true;
    // The ring's job is done: the call itself registers with Android as its own
    // call (VoiceAudioService), so the ringing one ends now rather than lingering
    // as a second call. Cleared first, so its end is not taken for a decline.
    _activeCallUuid = null;
    _activeCall = null;
    RNCallKeep.reportEndCallWithUUID(callUUID, ANSWERED_ELSEWHERE);
    startVoiceCall(call.chatId, auto ? 'hands-free' : 'call', {
      ...(call.message !== undefined ? { callReason: call.message } : {}),
      ...(auto ? { transientFocus: true } : {}),
    });
    useVoiceStore.getState().setIncoming(null);
  });

  RNCallKeep.addEventListener('endCall', ({ callUUID }) => {
    if (callUUID !== _activeCallUuid) return;
    try {
      if (_activeCall) {
        getWs().send({
          type: 'chat.call_response',
          callId: _activeCall.callId,
          response: 'decline',
        });
      }
    } catch (e) {
      useUiStore
        .getState()
        .pushError(errorCopy.failed('call response'), { detail: (e as Error).message });
    }
    _activeCallUuid = null;
    _activeCall = null;
    useVoiceStore.getState().setIncoming(null);
  });

  _initialised = true;
}

/**
 * Display the incoming-call UI for a chat.call_request, or answer it on its own
 * when it says to. The same ring can arrive twice — over the live connection
 * and as a push — and is shown (and answered) once.
 */
export function showIncomingCall(call: IncomingCall): void {
  if (!_initialised) {
    throw new Error('callkeep: not initialised — call initCallKeep() at app start');
  }
  if (_activeCall?.callId === call.callId) return;
  const uuid = makeUuid();
  _activeCallUuid = uuid;
  _activeCall = call;
  RNCallKeep.displayIncomingCall(uuid, call.chatId, 'Patch', 'generic', false);
  if (call.autoAnswer === true) RNCallKeep.answerIncomingCall(uuid);
}

export function endActiveCall(): void {
  if (_activeCallUuid) RNCallKeep.endCall(_activeCallUuid);
  _activeCallUuid = null;
  _activeCall = null;
}

function makeUuid(): string {
  // RFC4122 v4-ish — good enough for a per-call identifier; avoids pulling
  // in a uuid runtime dep on the native side.
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += '-';
    const r = Math.floor(Math.random() * 16);
    if (i === 12) {
      out += '4';
    } else if (i === 16) {
      // `(r & 0x3) | 0x8` is always in [8,11], a valid `hex` index by
      // construction — the `?? fallback` only satisfies TypeScript's
      // noUncheckedIndexedAccess, never a real path.
      /* v8 ignore next */
      out += hex[(r & 0x3) | 0x8] ?? '8';
    } else {
      // `r` is always in [0,15], a valid `hex` index by construction — same
      // TypeScript-only fallback as above.
      /* v8 ignore next */
      out += hex[r] ?? '0';
    }
  }
  return out;
}
