// Playing an `auto-notify` interrupt on a surface that is not in a session
// (spec/07 § Speaking with no session open, spec/09 § Reaching the user).
//
// The server sends `chat.speak` instead of ringing when the account's reach is
// `auto-notify`. The surface opens a short audio session that NEVER starts the
// microphone — that is what lets a podcast keep playing underneath — asks the
// host to synthesise the message, plays it, and closes when the audio ends.
//
// What happened is kept as an `AnnouncementLog` and sent to the host over the
// session's own socket just before the session closes, and printed to the
// console, so an alert that never sounds explains itself (spec/07 § Call logs).
//
// There is no reply path. This is monitoring, not conversation: to answer, the
// user opens a session.

import { rawOf } from '@patch/wire';
import { AnnouncementLog } from '@patch/wire/audio';
import { pushVoiceError } from './voiceErrors.js';
import { openAudioSession, type AudioSession, type AudioSessionDeps } from './audioSession.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { ensureVoiceReady } from './voiceReadiness.js';
import { useChatStore } from '../stores/chatStore.js';

/** Test seam: inject the audio-session opener. */
type Opener = typeof openAudioSession;
let openImpl: Opener = openAudioSession;
export function __setSpeakOpenerForTests(o: Opener | null): void {
  openImpl = o ?? openAudioSession;
}

/**
 * Longest a single spoken interrupt may hold the session open. A host that
 * never sends `audio.tts_end` (a dead Kokoro, a dropped socket) must not leave
 * the session — and on mobile the podcast — parked indefinitely.
 */
export const SPEAK_TIMEOUT_MS = 60_000;

/** The one alert in flight: how to close it, and why. */
let active: { finish: (reason: string) => void } | null = null;

/**
 * Speak `message` on `chatId`. A session already open takes precedence and this
 * is a no-op: the host speaks a `patch_call` straight into an open session,
 * so playing it here as well would say it twice.
 */
export async function speakInterrupt(
  callId: string,
  chatId: string,
  message: string,
  deps?: AudioSessionDeps,
): Promise<void> {
  const log = new AnnouncementLog(callId);
  log.mark('speak_received');
  if (useVoiceStore.getState().call !== null) {
    log.mark('closed', 'a call is open and speaks it');
    console.info('[speak]', callId, log.summary());
    return;
  }
  // Cannot speak here right now: say so calmly, with the fix, and do not open a session.
  if (
    !ensureVoiceReady({ feature: 'spoken-alert' }, useChatStore.getState().chats[chatId]?.hostId)
  ) {
    log.mark('closed', 'voice not ready on this surface');
    console.warn('[speak]', callId, log.summary());
    return;
  }
  // One at a time: a second interrupt while the first is still speaking replaces
  // it rather than talking over it.
  active?.finish('superseded');
  active = null;
  let timer: number | undefined;
  let session: AudioSession | null = null;
  let done = false;
  const me = {
    finish: (reason: string): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) window.clearTimeout(timer);
      log.mark('closed', reason);
      if (active === me) active = null;
      if (session) {
        const frame = log.frame(session.sessionId);
        if (frame) session.send(frame);
        session.end(reason === 'spoken' ? 'spoken' : reason);
      }
      console.info('[speak]', callId, log.summary());
    },
  };
  active = me;
  try {
    session = await openImpl({
      chatId,
      role: 'announcement',
      withMic: false,
      deps: deps ?? {},
      callbacks: {
        onTranscriptPartial: () => {},
        onTranscriptFinal: () => {},
        onReplyAudio: () => log.mark('first_audio'),
        onTtsStart: () => log.mark('playback_start'),
        onTtsEnd: () => {
          log.mark('playback_end');
          me.finish('spoken');
        },
        onBargeIn: () => {},
        onLevel: () => {},
        onError: (m) => {
          useUiStore.getState().pushNotice('Voice stopped', undefined, m);
          me.finish(`error: ${m}`);
        },
        onHostError: (f) => {
          pushVoiceError(f);
          me.finish(`error: ${rawOf(f)}`);
        },
        onClose: (reason) => {
          // The socket is already gone: nothing can be sent, but it is on the console.
          if (!done) {
            done = true;
            if (timer !== undefined) window.clearTimeout(timer);
            log.mark('closed', `closed by the host${reason ? `: ${reason}` : ''}`);
            if (active === me) active = null;
            console.warn('[speak]', callId, log.summary());
          }
        },
      },
    });
    if (done) return;
    log.mark('open');
    session.speak(message);
    timer = window.setTimeout(() => me.finish('timeout'), SPEAK_TIMEOUT_MS);
  } catch (err) {
    done = true;
    if (active === me) active = null;
    log.mark('closed', `could not open: ${(err as Error).message}`);
    console.warn('[speak]', callId, log.summary());
    useUiStore.getState().pushNotice('Voice stopped', undefined, (err as Error).message);
  }
}
