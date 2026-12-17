// Stream engines — deepgram, elevenlabs, host (spec/07 § Dictation engines).
// The host's stream is the only source of the words, so a socket that fails is
// the dictation failing, said through `onError` — not a preview hiccup. A failed
// tidy-up on the host (`whisper_unavailable`) goes through `onPreviewError`: the
// live words still stand.
//
// A failure is reported exactly once: through `onError` if `finish` has not been
// called, otherwise through `finish`'s outcome — never both.

import { CLOSE_SERVER_RESTARTING } from '@patch/wire';
import {
  LIVE_FINISH_TIMEOUT_MS,
  createCapture,
  withTimeout,
  type DictationHandle,
} from './dictationCapture';
import { openNoteSocket, socketLost, type NoteFailure, type NoteSocket } from './dictationSocket';

/** A server update restart drops the live socket (close 4503); redial for this long, then fail. */
export const LIVE_RESTART_REDIAL_MS = 30_000;
export const LIVE_RESTART_REDIAL_INTERVAL_MS = 1_000;

export function startStreamDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (message: string) => void,
  onPreviewError: (message: string) => void,
): DictationHandle {
  let finished = false;
  let over = false;
  let failure: string | null = null;
  let lastHeard = '';
  let final: { resolve(text: string): void; reject(e: Error): void } | null = null;
  let redialUntil: number | null = null;
  let socket: NoteSocket;

  const capture = createCapture((message) => fail(message));

  function fail(message: string): void {
    if (failure !== null) return;
    failure = message;
    over = true;
    socket.close();
    void capture.stop(false);
    if (finished) final?.reject(new Error(message));
    else onError(message);
  }

  function describe(f: NoteFailure): string {
    if (f.kind === 'send') return `live dictation failed: ${f.message}`;
    if (f.kind !== 'mint') return f.message;
    return redialUntil === null
      ? `live dictation could not start: ${f.message}`
      : `live dictation could not reconnect after the server restarted: ${f.message}`;
  }

  // A going-away close means the server is restarting: a new session replays
  // everything captured so far, so no words are lost. A socket that fails
  // inside that window is simply tried again.
  function redials(f: NoteFailure): boolean {
    const inWindow = redialUntil !== null && !socket.opened && Date.now() < redialUntil;
    if (!inWindow) {
      if (f.code !== CLOSE_SERVER_RESTARTING) return false;
      redialUntil = Date.now() + LIVE_RESTART_REDIAL_MS;
    }
    setTimeout(() => {
      if (!over) dial();
    }, LIVE_RESTART_REDIAL_INTERVAL_MS);
    return true;
  }

  function dial(): void {
    socket = openNoteSocket(chatId, 'authoritative', {
      onFrame: (frame) => {
        if (frame.type === 'audio.transcript_partial') {
          lastHeard = frame.text;
          onPartial(frame.text);
        } else if (frame.type === 'audio.transcript_final') final?.resolve(frame.text);
      },
      onFail: (f) => {
        if (f.code === 'whisper_unavailable') onPreviewError(f.message);
        else if (!(socketLost(f) && redials(f))) fail(describe(f));
      },
    });
    capture.attach((pcm) => socket.send(pcm));
    if (final) socket.finish();
  }

  void capture.open();
  dial();

  return {
    async finish(send) {
      if (finished) return { kind: 'discarded' };
      finished = true;
      const reported = failure !== null;
      try {
        await capture.stop(send);
        if (!send || reported) return { kind: 'discarded' };
        if (capture.chunks.length === 0) return { kind: 'no-audio' };
        const text = await withTimeout(
          new Promise<string>((resolve, reject) => {
            final = { resolve, reject };
            if (failure !== null) reject(new Error(failure));
            else socket.finish();
          }),
          LIVE_FINISH_TIMEOUT_MS,
          'the live transcript',
        );
        return capture.outcome(text);
      } catch (e) {
        // Words already shown are never discarded because the end failed.
        const heard = lastHeard.trim();
        if (send && heard.length > 0)
          return { kind: 'partial', text: heard, reason: (e as Error).message };
        throw e;
      } finally {
        over = true;
        final = null;
        socket.close();
      }
    },
  };
}
