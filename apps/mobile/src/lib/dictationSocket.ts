import { surfaceIdOf } from './surfaceId';
// The host audio socket for a note session (spec/07 § Dictation into the
// composer): mint a token, open, `audio.session_start`, send PCM, answer the
// heartbeat, decode what comes back.
//
// The session is only ever ended with `audio.session_end {reason: 'cancelled'}`
// (session.ts: cancelled → close with no finalize) — NEVER `'committed'`, which
// would make the host run `finalizeNote` and auto-send an agent turn. Dictation
// never auto-sends; the composer decides that. role 'voice-note' because
// `VoiceSession` never commits a note on VAD silence: only a gesture ends it.
//
// Two policies for a failure:
//   preview       — the socket only decorates a recording whose transcript does
//                   not depend on it. A failure is reported ONCE (a dead
//                   preview must be seen, not repeated) and nothing else changes.
//   authoritative — the socket is the only source of the words, so every
//                   failure is handed to the engine, which fails the dictation.

import { decodeAudio, type AudioEvent, type VoiceFailure } from '@patch/wire/audio';
import { answerHeartbeat } from './audioHeartbeat';
import { api } from '../api/rest';
import { audioWsUrl } from '../config';
import { SAMPLE_RATE } from './dictationCapture';

export interface NoteFailure {
  kind: 'mint' | 'connection' | 'frame' | 'send' | 'host';
  message: string;
  /** The close code of a `connection` failure. */
  code?: number | undefined;
  /** A `host` failure: what the host's `audio.error` said. */
  failure?: VoiceFailure;
}

/** The socket is gone and will say nothing more; a new one has to be opened. */
export const socketLost = (f: NoteFailure): boolean => f.kind === 'mint' || f.kind === 'connection';

export interface NoteSocket {
  readonly opened: boolean;
  /** The host said it settles the dictation's words (known once the token is minted); false before that and on an older host. */
  readonly resumable: boolean;
  /** Queued until the socket opens, then flushed in order. */
  send(pcm: Int16Array): void;
  /** Ask the host for the final transcript; queued behind the audio like `send`. */
  finish(): void;
  /** End the session and go quiet: nothing is reported after this. */
  close(): void;
}

type Item = Int16Array | 'finish';

export function openNoteSocket(
  chatId: string,
  policy: 'preview' | 'authoritative',
  on: { onFrame(frame: AudioEvent): void; onFail(failure: NoteFailure): void },
): NoteSocket {
  const label = policy === 'preview' ? 'the audio connection' : 'the live dictation connection';
  const queue: Item[] = [];
  let ws: WebSocket | null = null;
  let sessionId = '';
  let opened = false;
  let closed = false;
  let reported = false;
  let resumable = false;

  function shutdown(endSession: boolean): void {
    closed = true;
    queue.length = 0;
    if (endSession && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'audio.session_end', reason: 'cancelled' }));
    }
    ws?.close();
  }
  function fail(failure: NoteFailure): void {
    if (closed) return;
    if (policy === 'preview') {
      if (reported) return;
      reported = true;
      console.error(`[patch-voice] live dictation preview: ${failure.message}`);
    }
    if (socketLost(failure)) shutdown(false);
    on.onFail(failure);
  }
  function io(work: () => void): void {
    try {
      work();
    } catch (e) {
      fail({ kind: 'send', message: (e as Error).message });
    }
  }
  function write(item: Item): void {
    if (item === 'finish') {
      ws!.send(JSON.stringify({ type: 'audio.dictation_finish', sessionId }));
      return;
    }
    ws!.send(
      JSON.stringify({
        type: 'audio.pcm16',
        ts: Date.now(),
        sampleRate: SAMPLE_RATE,
        samples: item.length,
      }),
    );
    ws!.send(item.buffer as ArrayBuffer);
  }
  function enqueue(item: Item): void {
    if (closed) return;
    if (opened) io(() => write(item));
    else queue.push(item);
  }

  void (async () => {
    try {
      const me = await api.me();
      const tok = await api.voiceToken(chatId, 'voice-note').catch((e: unknown) => {
        // The server names an away host in `message`; the bare code is no use to read.
        const body = (e as { body?: { message?: unknown } | null }).body;
        if (typeof body?.message === 'string') throw new Error(body.message);
        throw e;
      });
      if (closed) return;
      sessionId = tok.sessionId;
      resumable = policy === 'authoritative' && tok.resumable === true;
      const socket = new WebSocket(audioWsUrl(tok.audioUrl));
      ws = socket;
      socket.onopen = (): void => {
        if (closed) return;
        io(() => {
          socket.send(
            JSON.stringify({
              type: 'audio.session_start',
              sessionId,
              accountId: me.account.accountId,
              surfaceId: surfaceIdOf(me),
              surfaceKind: 'mobile',
              chatId,
              role: 'voice-note',
              token: tok.token,
              ...(resumable ? { resumable: true } : {}),
            }),
          );
          opened = true;
          for (const item of queue.splice(0)) write(item);
        });
      };
      socket.onmessage = (evt: WebSocketMessageEvent): void => {
        if (closed || typeof evt.data !== 'string') return; // TTS chunks are irrelevant to a note session.
        let frame: AudioEvent;
        try {
          frame = decodeAudio(evt.data);
        } catch (e) {
          fail({ kind: 'frame', message: `malformed audio frame: ${(e as Error).message}` });
          return;
        }
        answerHeartbeat(socket, frame);
        if (frame.type === 'audio.error')
          fail({ kind: 'host', message: frame.message, failure: frame });
        else on.onFrame(frame);
      };
      socket.onerror = (): void => fail({ kind: 'connection', message: `${label} failed` });
      socket.onclose = (evt: { code?: number; reason?: string }): void => {
        const detail = evt?.code ? ` (${evt.code}${evt.reason ? `: ${evt.reason}` : ''})` : '';
        fail({ kind: 'connection', message: `${label} closed${detail}`, code: evt?.code });
      };
    } catch (e) {
      fail({ kind: 'mint', message: (e as Error).message });
    }
  })();

  return {
    get opened() {
      return opened;
    },
    get resumable() {
      return resumable;
    },
    send: enqueue,
    finish: () => enqueue('finish'),
    close() {
      if (!closed) shutdown(true);
    },
  };
}
