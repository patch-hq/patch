// Playing an `auto-notify` interrupt with no session open (spec/07 § Speaking
// with no session open, spec/09 § Reaching the user).
//
// The phone opens a short audio session that NEVER starts the microphone —
// that is what lets a podcast keep playing underneath — asks the host to
// synthesise the message, plays it through the same native AudioTrack sink a
// call uses, and closes when the audio ends. Transient-exclusive audio focus is
// taken for the length of the message, so the podcast pauses and then resumes
// on its own.
//
// What happened is kept as an `AnnouncementLog` and sent to the host over the
// session's own socket just before it closes, and printed to the console, so
// an alert that never sounds explains itself (spec/07 § Call logs).
//
// There is no reply path. This is monitoring, not conversation.

import { ensureVoiceReady } from './voiceReadiness';
import { useChatStore } from '../stores/chatStore';
import { Audio } from 'expo-av';
import { AnnouncementLog, decodeAudio, type AudioEvent } from '@patch/wire/audio';
import { answerHeartbeat } from './audioHeartbeat';
import { api } from '../api/rest';
import { audioWsUrl } from '../config';
import { useVoiceStore } from '../stores/voiceStore';
import { useUiStore } from '../stores/uiStore';
import { startTtsPlayback, writeTtsPcm, stopTtsPlayback } from './voiceTts';

/**
 * Longest a single spoken interrupt may hold the audio. A host that never
 * sends `audio.tts_end` must not leave the podcast paused indefinitely.
 */
export const SPEAK_TIMEOUT_MS = 60_000;

let _ws: WebSocket | null = null;
let _timer: ReturnType<typeof setTimeout> | null = null;
/** Waiting for the queued speech to be heard before this interrupt closes. */
let _endTimer: ReturnType<typeof setTimeout> | null = null;
/** 24 kHz mono PCM16: the bytes the sink plays each millisecond. */
const TTS_BYTES_PER_MS = 48;
/** Which interrupt owns the audio. A replaced one's late events must not end its successor. */
let _gen = 0;
/** The interrupt that owns the socket, so whoever closes it can say why. */
let _current: { log: AnnouncementLog; sessionId: string } | null = null;

/** Say why the current interrupt is closing, and send its log while the socket is still open. */
function recordClose(reason: string): void {
  const cur = _current;
  _current = null;
  if (!cur) return;
  cur.log.mark('closed', reason);
  const frame = cur.log.frame(cur.sessionId);
  if (frame && _ws && _ws.readyState === WebSocket.OPEN) {
    try {
      _ws.send(JSON.stringify(frame));
    } catch {
      // The socket went under us: the console line below is what is left.
    }
  }
  console.info('[speak]', cur.sessionId, cur.log.summary());
}

async function teardown(reason: string): Promise<void> {
  recordClose(reason);
  if (_timer) clearTimeout(_timer);
  _timer = null;
  if (_endTimer) clearTimeout(_endTimer);
  _endTimer = null;
  const ws = _ws;
  _ws = null;
  if (ws) {
    // We are the one closing it: its own close/message events are not news.
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // Already closed; closing is the source of truth either way.
    }
  }
  // A call that has come up since owns the sink and the audio mode now; handing
  // them back here would cut the agent off mid-sentence.
  if (useVoiceStore.getState().activeSession) return;
  await stopTtsPlayback().catch(() => undefined);
  // Hand the audio back — this is what lets the paused podcast resume.
  await Audio.setAudioModeAsync({
    allowsRecordingIOS: false,
    playsInSilentModeIOS: true,
    staysActiveInBackground: false,
    shouldDuckAndroid: true,
    playThroughEarpieceAndroid: false,
  }).catch(() => undefined);
}

/**
 * Speak `message` on `chatId`. A session already open takes precedence and this
 * is a no-op: the host speaks a `patch_call` straight into an open session,
 * so playing it here as well would say it twice.
 */
export function speakInterrupt(callId: string, chatId: string, message: string): void {
  const log = new AnnouncementLog(callId);
  log.mark('speak_received');
  if (useVoiceStore.getState().activeSession) {
    log.mark('closed', 'a call is open and speaks it');
    console.info('[speak]', callId, log.summary());
    return;
  }
  // Cannot speak here right now: say so calmly, with the fix, and open no session.
  if (
    !ensureVoiceReady({ feature: 'spoken-alert' }, useChatStore.getState().chats[chatId]?.hostId)
  ) {
    log.mark('closed', 'voice not ready on this surface');
    console.warn('[speak]', callId, log.summary());
    return;
  }
  const gen = ++_gen;
  /** Replaced by a newer interrupt, or a call has come up and owns the audio. */
  const stale = (): boolean => gen !== _gen || useVoiceStore.getState().activeSession !== null;
  /** End THIS interrupt — a no-op once another has replaced it. */
  const finish = (reason: string): void => {
    if (gen === _gen) void teardown(reason);
  };
  void (async () => {
    // A second interrupt while the first is still speaking replaces it rather
    // than talking over it.
    await teardown('superseded');
    try {
      if (stale()) return;
      const me = await api.me();
      const tok = await api.voiceToken(chatId, 'announcement');
      if (stale()) return;
      if (!tok.audioUrl) throw new Error('server returned empty audioUrl');
      // Take the audio for the length of the message only. No recording flag:
      // this session holds no microphone, which is the whole point.
      await Audio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        staysActiveInBackground: true,
        shouldDuckAndroid: false,
        playThroughEarpieceAndroid: false,
      });
      if (stale()) return;
      await startTtsPlayback();
      // No stop here: the sink is shared, and whoever replaced this interrupt
      // (another interrupt, or a call) now owns it.
      if (stale()) return;
      const ws = new WebSocket(audioWsUrl(tok.audioUrl));
      _ws = ws;
      _current = { log, sessionId: tok.sessionId };
      ws.binaryType = 'arraybuffer';
      // The host sends a synthesised utterance faster than real time, so
      // `tts_end` arrives while most of it is still queued on the phone. Closing
      // then would cut the message off after its first words: the interrupt ends
      // when the speech sent so far would have finished playing.
      let playEnd = 0;
      let ended = false;
      ws.onmessage = (evt: WebSocketMessageEvent): void => {
        const data = evt.data as unknown;
        if (typeof data !== 'string') {
          if (data instanceof ArrayBuffer) {
            const usable = data.byteLength - (data.byteLength % 2);
            log.mark('first_audio');
            playEnd = Math.max(Date.now(), playEnd) + usable / TTS_BYTES_PER_MS;
            writeTtsPcm(usable === data.byteLength ? data : data.slice(0, usable));
            log.mark('playback_start');
          }
          return;
        }
        let frame: AudioEvent;
        try {
          frame = decodeAudio(data);
        } catch {
          return;
        }
        answerHeartbeat(ws, frame);
        if (frame.type === 'audio.tts_end') {
          ended = true;
          const done = (): void => {
            log.mark('playback_end');
            finish('spoken');
          };
          const wait = playEnd - Date.now();
          if (wait < 1) done();
          else _endTimer = setTimeout(done, wait);
        } else if (frame.type === 'audio.error') {
          useUiStore.getState().pushInvitation(frame.message);
          finish(`error: ${frame.message}`);
        }
      };
      ws.onopen = (): void => {
        ws.send(
          JSON.stringify({
            type: 'audio.session_start',
            sessionId: tok.sessionId,
            accountId: me.account.accountId,
            surfaceId: me.surface.surfaceId,
            surfaceKind: 'mobile',
            chatId,
            role: 'announcement',
            token: tok.token,
          }),
        );
        ws.send(JSON.stringify({ type: 'audio.speak', sessionId: tok.sessionId, text: message }));
        log.mark('open');
      };
      // The socket is already gone: nothing can be sent, but it is on the console.
      // A close after `tts_end` is not news: the speech is still playing out.
      ws.onclose = (): void => {
        if (!ended) finish('closed by the host');
      };
      _timer = setTimeout(() => finish('timeout'), SPEAK_TIMEOUT_MS);
    } catch (e) {
      log.mark('closed', `could not open: ${(e as Error).message}`);
      console.warn('[speak]', callId, log.summary());
      if (gen === _gen) await teardown('could not open');
      useUiStore.getState().pushInvitation((e as Error).message);
    }
  })();
}
