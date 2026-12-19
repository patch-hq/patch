// Stream engines — deepgram, elevenlabs, host (spec/07 § Dictation engines).
// The host's stream is the only source of the words, so a socket that fails is
// the dictation failing, said through `onError` — not a preview hiccup. A failed
// tidy-up on the host (`whisper_unavailable`) goes through `onPreviewError`: the
// live words still stand.
//
// A failure is reported exactly once: through `onError` if `finish` has not been
// called, otherwise through `finish`'s outcome — never both.

import {
  LIVE_FINISH_TIMEOUT_MS,
  createCapture,
  withTimeout,
  type DictationHandle,
} from './dictationCapture';
import { failureError, voiceFailureOf, type SurfaceFailure } from '@patch/wire';
import { openNoteSocket, socketLost, type NoteFailure, type NoteSocket } from './dictationSocket';

/** A live socket that drops (a network blip, a server restart) is redialled for this long, then the dictation fails. */
export const LIVE_REDIAL_MS = 30_000;
export const LIVE_REDIAL_INTERVAL_MS = 1_000;

export function startStreamDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onPreviewError: (message: string) => void,
): DictationHandle {
  let finished = false;
  let over = false;
  let failure: SurfaceFailure | null = null;
  let lastHeard = '';
  let final: { resolve(text: string): void; reject(e: Error): void } | null = null;
  let redialUntil: number | null = null;
  let socket: NoteSocket;

  const capture = createCapture((message) => fail(message));

  function fail(reason: SurfaceFailure): void {
    if (failure !== null) return;
    failure = reason;
    over = true;
    socket.close();
    void capture.stop(false);
    if (finished) final?.reject(failureError(reason));
    else onError(reason);
  }

  function describe(f: NoteFailure): SurfaceFailure {
    if (f.failure) return f.failure;
    if (f.kind === 'send') return `live dictation failed: ${f.message}`;
    if (f.kind !== 'mint') return f.message;
    return redialUntil === null
      ? `live dictation could not start: ${f.message}`
      : `live dictation lost its connection and could not reconnect: ${f.message}`;
  }

  // A socket that had opened and then dropped is dialled again: the new session
  // replays everything captured so far, so no words are lost. Dials that fail
  // are retried until the window from the drop runs out. A socket that never
  // opened at all is a dictation that could not start.
  function redials(): boolean {
    if (socket.opened) redialUntil = Date.now() + LIVE_REDIAL_MS;
    else if (redialUntil === null || Date.now() >= redialUntil) return false;
    setTimeout(() => {
      if (!over) dial();
    }, LIVE_REDIAL_INTERVAL_MS);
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
        if (f.failure?.code === 'whisper_unavailable') onPreviewError(f.message);
        else if (!(socketLost(f) && redials())) fail(describe(f));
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
            if (failure !== null) reject(failureError(failure));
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
          return {
            kind: 'partial',
            text: heard,
            reason: voiceFailureOf(e) ?? (e as Error).message,
          };
        throw e;
      } finally {
        over = true;
        final = null;
        socket.close();
      }
    },
  };
}
