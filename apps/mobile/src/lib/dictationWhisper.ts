// Whisper (spec/07 § Dictation engines): the host re-reads the growing
// recording for a live preview, and the WHOLE locally-buffered clip is uploaded
// on finish. The preview is expendable by design: the final transcript never
// touches the socket, so a quick tap that ends before the socket opens still
// captures the note (the failure that got the first streaming attempt reverted).

import { type SurfaceFailure } from '@patch/wire';
import { joinWords } from '@patch/client';
import { readPieces, readingOf, type Reading } from '@patch/wire/recording-pieces';
import { api } from '../api/rest';
import {
  MIN_UTTERANCE_MS,
  SAMPLE_RATE,
  createCapture,
  writeWav,
  type Capture,
  type DictationHandle,
  type DictationOutcome,
} from './dictationCapture';
import { openNoteSocket, type NoteSocket } from './dictationSocket';

/** Upload one piece of a recording for transcription; the api waits for the link. */
async function readPiece(pcm: Int16Array): Promise<string> {
  const { transcript } = await api.voiceTranscribe({
    name: 'dictation.wav',
    source: { uri: await writeWav(pcm, 'dictation'), mimeType: 'audio/wav' },
  });
  return transcript.trim();
}

/** The words of a recording, each piece not yet read read in order. */
export const transcribeReading = (reading: Reading): Promise<string> =>
  readPieces(reading, readPiece);

/**
 * The words of a stopped recording, read once; a read that fails keeps the recording for Try again. With a `tail`
 * only the recording from `tail.from` is read, and `tail.prefix` (the words the live leg had settled) leads it; a
 * tail read that fails keeps the whole recording, so Try again has every word.
 */
export async function readRecording(
  capture: Capture,
  tail?: { from: number; prefix: string },
): Promise<DictationOutcome> {
  const clip = capture.clip();
  if (!(clip instanceof Int16Array)) return clip;
  const part = tail && tail.from > 0 ? clip.subarray(tail.from) : clip;
  if (tail && tail.from > 0 && part.length < (MIN_UTTERANCE_MS / 1000) * SAMPLE_RATE)
    return capture.outcome(tail.prefix);
  const reading = readingOf(part);
  try {
    const words = await transcribeReading(reading);
    return capture.outcome(tail ? joinWords(tail.prefix, words) : words);
  } catch (e) {
    return { kind: 'failed', reading: readingOf(clip), reason: (e as Error).message, cause: e };
  }
}

export function startWhisperDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onPreviewError: (message: string) => void,
  onFrame?: (pcm: Int16Array) => void,
): DictationHandle {
  let finished = false;
  let socket: NoteSocket | null = null;
  const capture = createCapture((message) => fail(message), onFrame);

  function fail(failure: SurfaceFailure): void {
    if (finished) return;
    finished = true;
    socket?.close();
    onError(failure);
    void capture.stop(false);
  }

  // The socket opens only once the mic has: nothing is minted for a dictation
  // that never captured. Its failures are NOT `onError`, which would reset the
  // composer over what is, to the user, an invisible preview hiccup.
  void capture.open().then((started) => {
    if (!started || finished) return;
    const preview = openNoteSocket(chatId, 'preview', {
      onFrame: (frame) => {
        if (frame.type === 'audio.transcript_partial') onPartial(frame.text);
      },
      // The host refusing the surface (its backend has no key) is the one socket
      // answer that is not a preview hiccup: the upload would be refused with the
      // same sentence, so say it now, while the user is still holding the mic.
      onFail: (f) =>
        f.failure?.code === 'voice_key_missing' ? fail(f.failure) : onPreviewError(f.message),
    });
    socket = preview;
    capture.attach((pcm) => preview.send(pcm));
  });

  return {
    async finish(send) {
      if (finished) return { kind: 'discarded' };
      finished = true;
      socket?.close();
      await capture.stop(send);
      return send ? readRecording(capture) : { kind: 'discarded' };
    },
  };
}
