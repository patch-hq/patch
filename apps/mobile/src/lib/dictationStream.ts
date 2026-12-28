// Stream engines — deepgram, elevenlabs, host (spec/07 § Dictation engines).
// The host's stream gives the words as they are spoken, and the stop's final is the transcript while the
// stream stayed whole. When the socket drops, the live leg opens a new session and sends the audio from the last
// words the host settled (`audio.dictation_confirmed`), so nothing before that is heard twice; with the link
// down it waits for the link. What it cannot carry on — a host that cannot vouch for the audio, too much to send
// again, a host that refuses the session over its setup — stops the live words (`liveWordsNotice` says which),
// the microphone carries on into the recording, and the stop reads the recording from the settled mark through
// the transcribe route, once.

import { createLiveLeg, samplesFrom, usePresenceStore } from '@patch/client';
import {
  LIVE_FINISH_TIMEOUT_MS,
  createCapture,
  withTimeout,
  type DictationHandle,
} from './dictationCapture';
import { failureText, liveWordsNotice, type SurfaceFailure, type VoiceFailure } from '@patch/wire';
import { readingOf } from '@patch/wire/recording-pieces';
import { readRecording } from './dictationWhisper';
import { openNoteSocket, socketLost, type NoteFailure, type NoteSocket } from './dictationSocket';

/** The app's link to the host: up now, and told when it comes back. */
const appLink = {
  isUp: (): boolean => usePresenceStore.getState().connection === 'connected',
  onUp: (cb: () => void): (() => void) =>
    usePresenceStore.subscribe((s, prev) => {
      if (s.connection === 'connected' && prev.connection !== 'connected') cb();
    }),
};

export function startStreamDictation(
  chatId: string,
  onPartial: (text: string) => void,
  onError: (failure: SurfaceFailure) => void,
  onLiveLost: (notice: string | null) => void,
  onFrame?: (pcm: Int16Array) => void,
): DictationHandle {
  let finished = false;
  let failed = false;

  const capture = createCapture((message) => fail(message), onFrame);

  // The microphone, or a socket that broke in a way no new session mends, is said and ends the dictation.
  function fail(failure: SurfaceFailure): void {
    if (finished || failed) return;
    failed = true;
    leg.close();
    void capture.stop(false);
    onError(failure);
  }

  const leg = createLiveLeg({
    open: (frames) => {
      // A host that does not settle words is not asked to carry on: a drop only stops the live words.
      const carryOn = (): boolean => !socket.opened || socket.resumable;
      const socket: NoteSocket = openNoteSocket(chatId, 'authoritative', {
        onFrame: (frame) => {
          if (frame.type === 'audio.transcript_partial') frames.onPartial(frame.text);
          else if (frame.type === 'audio.transcript_final') frames.onFinal(frame.text);
          else if (frame.type === 'audio.dictation_confirmed')
            frames.onConfirmed(frame.samples, frame.text);
        },
        // A lost socket is carried on from; a host's answer or a socket that cannot be read only stops the live words.
        onFail: (f: NoteFailure) => {
          if (f.failure === undefined && !socketLost(f)) fail(f.message);
          else frames.onLost(f, f.failure === undefined && carryOn());
        },
      });
      return socket;
    },
    audioFrom: (from) => samplesFrom(capture.chunks, from),
    captured: () => capture.chunks.reduce((n, c) => n + c.length, 0),
    link: appLink,
    onWords: onPartial,
    onStopped: (f) => {
      const failure = f as NoteFailure | string;
      if (finished) return;
      if (typeof failure === 'string') onLiveLost(liveWordsNotice(undefined));
      else onLiveLost(liveWordsNotice(failure.failure as VoiceFailure | undefined));
      console.warn(
        `[patch-voice] live words stopped: ${typeof failure === 'string' ? failure : failure.failure ? failureText(failure.failure) : failure.message}`,
      );
    },
    onBack: () => {
      if (!finished) onLiveLost(null);
    },
  });
  void capture.open();
  capture.attach((pcm) => leg.push(pcm));

  return {
    async finish(send) {
      if (finished) return { kind: 'discarded' };
      finished = true;
      try {
        await capture.stop(send);
      } catch (e) {
        leg.close();
        const clip = capture.clip();
        return send && clip instanceof Int16Array
          ? { kind: 'failed', reading: readingOf(clip), reason: (e as Error).message, cause: e }
          : { kind: 'discarded' };
      }
      if (!send || failed) {
        leg.close();
        return { kind: 'discarded' };
      }
      if (capture.chunks.length === 0) {
        leg.close();
        return { kind: 'no-audio' };
      }
      const result = await withTimeout(
        leg.finish(LIVE_FINISH_TIMEOUT_MS),
        LIVE_FINISH_TIMEOUT_MS + 1000,
        'the live transcript',
      ).catch(() => null);
      leg.close();
      if (result?.kind === 'text') return capture.outcome(result.text);
      return readRecording(capture, result ?? undefined);
    },
  };
}
