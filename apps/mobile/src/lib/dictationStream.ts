// Stream engines — deepgram, elevenlabs, host (spec/07 § Dictation engines).
// The host's stream gives the words as they are spoken, and the stop's final is the transcript only
// while the stream stayed whole. Whatever is not whole — a socket that dropped, a host that could
// not vouch for all the audio, a final that never came — is not redialled and not replayed: the
// microphone carries on into the recording, the live words stop, and the stop reads the recording
// once through the transcribe route. A failed tidy-up on the host (`whisper_unavailable`) goes
// through `onPreviewError`: the live words still stand.

import {
  LIVE_FINISH_TIMEOUT_MS,
  createCapture,
  withTimeout,
  type DictationHandle,
} from './dictationCapture';
import { DICTATION_STREAM_LOST, failureText, type SurfaceFailure } from '@patch/wire';
import { readingOf } from '@patch/wire/recording-pieces';
import { readRecording } from './dictationWhisper';
import { openNoteSocket, socketLost, type NoteFailure } from './dictationSocket';

export function startStreamDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onPreviewError: (message: string) => void,
  onLiveLost: (reason: string) => void,
  onFrame?: (pcm: Int16Array) => void,
): DictationHandle {
  let finished = false;
  let failed = false;
  let lost: string | null = null;
  let final: { resolve(text: string): void; reject(e: Error): void } | null = null;

  const capture = createCapture((message) => fail(message), onFrame);

  // The microphone, or the host refusing the session (no key), cannot be read around: it is said.
  function fail(failure: SurfaceFailure): void {
    if (finished || failed) return;
    failed = true;
    socket.close();
    void capture.stop(false);
    onError(failure);
  }

  function lose(f: NoteFailure): void {
    if (lost !== null) return;
    lost = f.failure ? failureText(f.failure) : f.message;
    socket.close();
    final?.reject(new Error(lost));
    if (!finished) onLiveLost(lost);
  }

  const socket = openNoteSocket(chatId, 'authoritative', {
    onFrame: (frame) => {
      if (frame.type === 'audio.transcript_partial') onPartial(frame.text);
      else if (frame.type === 'audio.transcript_final') final?.resolve(frame.text);
    },
    onFail: (f) => {
      if (f.failure?.code === 'whisper_unavailable') onPreviewError(f.message);
      else if (
        socketLost(f) ||
        (f.failure !== undefined && DICTATION_STREAM_LOST.has(f.failure.code))
      )
        lose(f);
      else fail(f.failure ?? f.message);
    },
  });
  void capture.open();
  capture.attach((pcm) => socket.send(pcm));

  return {
    async finish(send) {
      if (finished) return { kind: 'discarded' };
      finished = true;
      try {
        await capture.stop(send);
      } catch (e) {
        socket.close();
        const clip = capture.clip();
        return send && clip instanceof Int16Array
          ? { kind: 'failed', reading: readingOf(clip), reason: (e as Error).message }
          : { kind: 'discarded' };
      }
      if (!send || failed) {
        socket.close();
        return { kind: 'discarded' };
      }
      if (capture.chunks.length === 0) {
        socket.close();
        return { kind: 'no-audio' };
      }
      let live: string | null = null;
      if (lost === null) {
        try {
          live = await withTimeout(
            new Promise<string>((resolve, reject) => {
              final = { resolve, reject };
              socket.finish();
            }),
            LIVE_FINISH_TIMEOUT_MS,
            'the live transcript',
          );
        } catch {
          live = null;
        }
      }
      socket.close();
      return live === null ? readRecording(capture) : capture.outcome(live);
    },
  };
}
