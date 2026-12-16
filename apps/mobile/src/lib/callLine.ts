// The agent call's line on this phone (spec/07 § A dropped call comes back): each
// attempt's session, opened and read here. The session itself — the audio socket,
// the microphone streaming up it as `audio.pcm16` frames, the echo of every host
// heartbeat, and playback of the reply's 24 kHz PCM — runs on native threads in
// the voice service (callTransport.ts), never through this JS: React Native
// throttles it and stops its timers once the phone is locked or the app is in the
// background, and a call has to keep going there. This reads the host's control
// frames to drive the call bar and the line, and sends the few control frames JS
// owns (mode, call log, session end). NO FALLBACK: a microphone or player that
// cannot start fails the call and says why.
//
// Nothing in this file is specific to the `local` pipeline: `gemini` (Gemini
// Live) and `openai` (OpenAI Realtime) are relayed by the HOST over the same
// audio WSS, so no provider key or ephemeral token reaches the phone.

import { getRecordingPermissionsAsync } from 'expo-audio';
import {
  AUDIO_NOTICE_CODES,
  decodeAudio,
  type AudioCallLogEvent,
  type AudioEvent,
  type AudioHeartbeatEvent,
  type HandsFreeFollowUpSeconds,
  type AudioVideoFrameEvent,
  type AudioVideoStateEvent,
} from '@patch/wire/audio';
import type { CallLine } from '@patch/wire/call-line';
import { errorCopy } from '@patch/wire';
import { api } from '../api/rest';
import { audioWsUrl } from '../config';
import { playCallSound } from './callSounds';
import { flushCallPlayback, openCallTransport, type CallTransport } from './callTransport';
import { holdCallService } from './callService';
import { quiet } from './callSurface';
import { addressWordOrNull, handsFreeFollowUpSeconds, handsFreeSpeech } from './preferences';
import { describeMicSilent, describeVoiceError } from './voiceEngine';
import { ensurePermission } from './permissionGate';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';

export class VoiceAudioConnectError extends Error {
  override readonly name = 'VoiceAudioConnectError';
  override readonly cause?: Error;
  constructor(message: string, cause?: Error) {
    super(message);
    if (cause) this.cause = cause;
  }
}

/** The open attempt's native session, and whether its socket is open. */
let _call: CallTransport | null = null;
let _callOpen = false;
/** The attempt `_call` belongs to. */
let _callAttempt = 0;

/** Close the open attempt's session. */
export function closeCall(): void {
  const call = _call;
  _call = null;
  _callOpen = false;
  call?.close();
}

/** Close the session of `attempt`, if it is still the open one. */
export function closeAttempt(attempt: number): void {
  if (_callAttempt === attempt) closeCall();
}

/** Send a control frame on the open session; false when there is none. */
export function sendCallFrame(frame: unknown): boolean {
  const call = _call;
  if (call === null || !_callOpen) return false;
  void call.send(frame).then(
    (sent) => {
      if (!sent) console.log(`[patch-voice] call frame not sent: the session has closed`);
    },
    (e: unknown) => console.log(`[patch-voice] call frame send failed: ${String(e)}`),
  );
  return true;
}

/**
 * A frame of video, or the camera starting or stopping, up the open call
 * (spec/07 § Video on a call). False when no session is open to take it.
 */
export function sendVideoFrame(
  frame: Omit<AudioVideoFrameEvent, 'sessionId'> | Omit<AudioVideoStateEvent, 'sessionId'>,
): boolean {
  const sessionId = useVoiceStore.getState().activeSession?.sessionId ?? '';
  if (sessionId === '') return false;
  return sendCallFrame({ ...frame, sessionId });
}

export function sendOn(attempt: number, frame: AudioHeartbeatEvent | AudioCallLogEvent): boolean {
  return _callAttempt === attempt && sendCallFrame(frame);
}

/** Reply audio is PCM16 mono at 24 kHz: 48 bytes a millisecond. */
const REPLY_AUDIO_BYTES_PER_MS = 48;
/** When the reply audio received so far will have played (epoch ms). */
let _replyPlaysUntil = 0;

/** Open one attempt's session: token, permission, the call's service, then the native session. */
export async function openAttempt(
  line: CallLine,
  callId: string,
  chatId: string,
  attempt: number,
  opts: { callReason?: string },
): Promise<void> {
  const current = (): boolean => line.isCurrent(attempt);
  try {
    // Identity is required in the host session_start frame; mint a
    // one-shot token bound to (this surface, chatId) for a sustained call.
    const addressWord = addressWordOrNull();
    const me = await api.me();
    const tok = await api.voiceToken(chatId, 'voice-call');
    // From here the host may have this session, so a call that fails or is
    // hung up from now on ends it there too.
    line.dialled(attempt, tok.sessionId);
    if (!current()) return; // ended, replaced or timed out during the mint
    if (!tok.audioUrl) {
      throw new Error('server returned empty audioUrl');
    }
    console.log(
      `[patch-voice] call token minted sessionId=${tok.sessionId} audioUrl=${tok.audioUrl}`,
    );
    if (!(await ensurePermission('microphone'))) {
      throw new Error('mic permission denied');
    }
    if (!current()) return;
    // No audio mode (setAudioModeAsync) here: on Android it sets MODE_NORMAL and turns the
    // speakerphone on, undoing the headset route the voice service sets, so the
    // reply played from the phone with earbuds in. The service owns the route.

    // Upgrade the call bar to this attempt's session (real id + audio URL).
    // The timer keeps running off the call's own start.
    const startedAt = useVoiceStore.getState().activeSession?.startedAt ?? Date.now();
    useVoiceStore.getState().upgradeActive({
      callId,
      sessionId: tok.sessionId,
      chatId,
      audioUrl: tok.audioUrl,
      startedAt,
    });
    console.log(
      `[patch-voice] voiceCall session live sessionId=${tok.sessionId} audioUrl=${tok.audioUrl}`,
    );

    // The foreground service holds phoneCall|microphone for the call's life, and the
    // microphone opens on the route Android has said the call will keep.
    await holdCallService(chatId);
    if (!current()) return;

    // The session runs natively (callTransport.ts). The server returns a
    // RELATIVE `/audio/<id>` path, resolved against the audio plane (same-origin
    // in prod; the direct host port in dev). `audio.session_start` goes the
    // moment the socket opens, so the host binds the session without waiting on JS.
    const wsUrl = audioWsUrl(tok.audioUrl);
    const start = {
      type: 'audio.session_start' as const,
      sessionId: tok.sessionId,
      accountId: me.account.accountId,
      surfaceId: me.surface.surfaceId,
      surfaceKind: 'mobile' as const,
      chatId,
      role: 'voice-call' as const,
      token: tok.token,
      // The phone's microphone runs the platform echo cancel; the host bypasses its own.
      mode: useVoiceStore.getState().callMode,
      ...(addressWord !== null ? { addressWord } : {}),
      ...(handsFreeFollowUpSeconds() > 0
        ? { followUpSeconds: handsFreeFollowUpSeconds() as HandsFreeFollowUpSeconds }
        : {}),
      ...handsFreeSpeech(),
      callId,
      ...(opts.callReason !== undefined ? { callReason: opts.callReason } : {}),
    };
    let replies = 0;
    // The open event can arrive before openCallTransport resolves.
    let opened = false;
    let call: CallTransport;
    try {
      call = await openCallTransport(wsUrl, start, {
        onOpen: () => {
          opened = true;
          if (_call !== null && _callAttempt === attempt) _callOpen = true;
          console.log(`[patch-voice] call session open ${wsUrl}; session_start sent, mic opening`);
        },
        onFrame: (text) => onHostFrame(line, attempt, tok.sessionId, text),
        onReplyAudio: (bytes) => {
          if (replies++ === 0) console.log(`[patch-voice] call first reply audio (${bytes}B)`);
          line.turn('reply_audio');
          const now = Date.now();
          _replyPlaysUntil = Math.max(_replyPlaysUntil, now) + bytes / REPLY_AUDIO_BYTES_PER_MS;
          line.replyAudio(attempt, _replyPlaysUntil - now);
        },
        onMicError: (message) => {
          // LOUD + visible in the call bar — never a live-looking call that hears nothing.
          console.log(`[patch-voice] call microphone FAILED: ${message}`);
          line.fail(attempt, `mic failed: ${message}`);
        },
        onAudioStopped: (reason, detail) => {
          // The phone's own audio stopped under a live line: log why.
          console.log(`[patch-voice] call audio stopped (${reason}): ${detail}`);
          line.audioStopped(reason, detail);
        },
        onClose: ({ reason, error }) => {
          if (_callAttempt === attempt) {
            _call = null;
            _callOpen = false;
          }
          if (!current()) return;
          // The host closes a line itself when the call moved, was paused, or
          // ended: its record says which, and the controller hangs up. Any other
          // close is the line dropping, and the line decides what that means.
          if (
            reason === 'transferred' ||
            reason === 'ended_by_agent' ||
            reason === 'ended' ||
            reason === 'paused'
          )
            return;
          line.lost(
            attempt,
            'connection_closed',
            error === null
              ? 'Call dropped — the audio connection closed'
              : `Call dropped — audio connection error: ${error}`,
          );
        },
      });
    } catch (e) {
      throw new VoiceAudioConnectError(
        `failed to open the call's audio session: ${(e as Error).message}`,
        e as Error,
      );
    }
    if (!current()) {
      call.close();
      return;
    }
    _call = call;
    _callAttempt = attempt;
    _callOpen = opened;
  } catch (e) {
    if (!current()) return;
    // Setup failed (token / permission / TTS-init / WS-open). A first dial
    // has failed and says why; a redial tries again (the line decides).
    console.log(`[patch-voice] call setup FAILED: ${(e as Error).message}`);
    line.lost(attempt, 'connection_closed', (e as Error).message);
  }
}

/**
 * A control frame from the host on `attempt`'s session. The heartbeat has
 * already been answered natively; here it feeds the line.
 */
function onHostFrame(line: CallLine, attempt: number, sessionId: string, text: string): void {
  let frame: AudioEvent;
  try {
    frame = decodeAudio(text);
  } catch (e) {
    console.error('call audio frame:', (e as Error).message);
    return;
  }
  switch (frame.type) {
    case 'audio.heartbeat':
      line.heartbeat(attempt, frame);
      break;
    case 'audio.cost_warning':
      useVoiceStore.getState().setCallCostWarning(frame);
      break;
    case 'audio.state':
      // Daemon-driven turn phase (spec/15 § Voice states) — drives the call
      // bar's LISTENING → TRANSCRIBING → THINKING → SPEAKING indicator. The
      // first one that is not `connecting` is the host acknowledging the
      // session: the line is live.
      console.log(`[patch-voice] call state → ${frame.state}`);
      if (frame.state !== 'connecting') {
        const wasLive = line.phase === 'live';
        line.acked(attempt, sessionId);
        // Live, or the agent started speaking: either way the quiet clock restarts.
        if (!wasLive || frame.state === 'speaking') quiet.heard();
      }
      if (frame.state === 'transcribing') line.turn('speech_end');
      useVoiceStore.getState().setCallPhase(frame.state);
      break;
    case 'audio.transcript_partial':
      quiet.heard();
      // The words themselves reach the chat from the host; here they only mean
      // the user is speaking. The voice model streams faster than real time, so the host calls the
      // turn finished (tts_end → listening) while seconds of it are still
      // queued on the phone. The model then has nothing to interrupt and sends
      // no barge_in, so the user's words must stop the playback here. Not in
      // hands-free: speech there is not necessarily for Patch.
      if (
        useVoiceStore.getState().callPhase === 'listening' &&
        useVoiceStore.getState().callMode !== 'hands-free'
      ) {
        console.log('[patch-voice] call user speech over queued reply → flush playback');
        flushCallPlayback();
      }
      useVoiceStore.getState().setCallLive(frame.text);
      useVoiceStore.getState().setCallPhase('transcribing');
      break;
    case 'audio.transcript_final':
      quiet.heard();
      useVoiceStore.getState().setCallLive('');
      // Final for this utterance; the committed user turn is the chat's own
      // message. The host has moved to
      // 'thinking' (it emits audio.state), but set it here too so the UI
      // advances even if that frame is reordered or lost.
      if (frame.addressed === false) {
        // Heard but not sent (spec/07 § Session modes): no turn is coming, so
        // the phase goes straight back to listening and the words are shown
        // greyed rather than vanishing as if the mic were dead.
        useVoiceStore.getState().setCallUnaddressed(frame.text);
        useVoiceStore.getState().setCallPhase('listening');
        break;
      }
      line.turn('transcript');
      useVoiceStore.getState().setCallUnaddressed(null);
      useVoiceStore.getState().setCallPhase('thinking');
      break;
    case 'audio.tts_end':
      quiet.heard();
      // Speaking finished (or barge-in) → back to listening: the canonical
      // end-of-turn signal (the host emits no audio.state after tts_end).
      line.turn('reply_end');
      useVoiceStore.getState().setCallPhase('listening');
      break;
    case 'audio.barge_in':
      // The user spoke over the agent; the native session has already cut playback.
      _replyPlaysUntil = 0;
      line.replyStopped();
      useVoiceStore.getState().setCallPhase('listening');
      break;
    case 'audio.follow_up':
      useVoiceStore
        .getState()
        .setCallFollowUp(frame.seconds > 0 ? Date.now() + frame.seconds * 1000 : null);
      break;
    case 'audio.call_switched':
      void playCallSound('switched');
      break;
    case 'audio.passed_to_agent':
      void playCallSound('passed-to-agent');
      break;
    case 'audio.error': {
      // A failure the call carries on through (a voice tool, a silent
      // microphone): said, not fatal.
      if (AUDIO_NOTICE_CODES.has(frame.code)) {
        console.log(`[patch-voice] call notice ${frame.code}: ${frame.message}`);
        if (frame.code === 'mic_silent') {
          // Say what to do about it, once the permission is checked.
          void describeMicSilent(frame.message, {
            has: async () => (await getRecordingPermissionsAsync()).granted,
            ask: () => ensurePermission('microphone'),
          })
            .then((t) =>
              useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: t }),
            )
            .catch((e: unknown) =>
              useUiStore.getState().pushError(errorCopy.title('micFailed'), { detail: String(e) }),
            );
          break;
        }
        useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: frame.message });
        break;
      }
      // LOUD + visible: the call bar names it. A hosted engine's failure names the engine.
      console.log(`[patch-voice] call audio.error ${frame.code}: ${frame.message}`);
      // The host went away under the call (it restarted, or the server lost
      // it): the line is lost, not failed (spec/07 § A dropped call comes back).
      if (frame.code === 'host_unreachable') {
        line.lost(attempt, 'host_unreachable', describeVoiceError(frame.code, frame.message));
        break;
      }
      // Every other error is one the host ends the call on.
      line.fail(attempt, describeVoiceError(frame.code, frame.message));
      break;
    }
    default:
      // session_* are not surface-actionable here.
      break;
  }
}

// The mode flips in place: the host is told, and nothing is reopened (spec/07 § Session modes).
useVoiceStore.subscribe((st, prev) => {
  if (
    st.callMode === prev.callMode ||
    st.activeSession === null ||
    st.activeSession.sessionId === ''
  )
    return;
  sendCallFrame({ type: 'audio.mode', sessionId: st.activeSession.sessionId, mode: st.callMode });
});
