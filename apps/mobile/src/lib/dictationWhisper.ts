// Whisper (spec/07 § Dictation engines): the host re-reads the growing
// recording for a live preview, and the WHOLE locally-buffered clip is uploaded
// on finish. The preview is expendable by design: the final transcript never
// touches the socket, so a quick tap that ends before the socket opens still
// captures the note (the failure that got the first streaming attempt reverted).

import { type SurfaceFailure, type VoiceFailure } from '@patch/wire';
import { api } from '../api/rest';
import { createCapture, writeWav, type DictationHandle } from './dictationCapture';
import { openNoteSocket, type NoteSocket } from './dictationSocket';

/** Upload a recorded clip for transcription; the api waits for the link. */
export async function transcribeClip(uri: string): Promise<string> {
  const { transcript } = await api.voiceTranscribe({
    name: 'dictation.wav',
    source: { uri, mimeType: 'audio/wav' },
  });
  return transcript.trim();
}

export function startWhisperDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onPreviewError: (message: string) => void,
): DictationHandle {
  let finished = false;
  let socket: NoteSocket | null = null;
  const capture = createCapture(onError);

  // The host refusing the surface (its backend has no key) is the one socket
  // answer that is not a preview hiccup: the upload would be refused with the
  // same sentence, so say it now, while the user is still holding the mic.
  function refuse(failure: VoiceFailure): void {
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
      onFail: (f) =>
        f.failure?.code === 'voice_key_missing' ? refuse(f.failure) : onPreviewError(f.message),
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
      if (!send) return { kind: 'discarded' };
      const clip = capture.clip();
      if (!(clip instanceof Int16Array)) return clip;
      const uri = await writeWav(clip, 'dictation');
      try {
        return capture.outcome(await transcribeClip(uri));
      } catch (e) {
        return { kind: 'failed', uri, reason: (e as Error).message };
      }
    },
  };
}
