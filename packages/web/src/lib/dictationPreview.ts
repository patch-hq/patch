// Live preview for composer dictation on web (spec/07 § Dictation into the
// composer).
//
// The authoritative transcript is NOT this module's business. `voiceRecorder`
// captures the clip locally and `POST /api/voice/transcribe` returns the final
// words; that path is unchanged and does not depend on anything here. All this
// does is open the host's audio session ALONGSIDE that recording, tee the
// same microphone samples into it, and hand back the `audio.transcript_partial`
// frames the host emits as it re-transcribes the growing utterance — so the
// user sees words while they are still talking.
//
// Two rules follow from that split, and both are deliberate:
//
//   - The preview does not capture. The session is opened with
//     `withMic: false` and fed via `sendPcm` from the recording's own frames, so
//     the words it was not yet connected for are queued rather than lost.
//   - A preview failure is NOT a dictation failure, so it must not abort the
//     recording — but it is not swallowed either. It is reported through
//     `onPreviewError`, which surfaces it and logs it, so a live path that has
//     quietly stopped working is visible rather than looking like "Groq just
//     didn't send any partials this time".
//
// The session is always closed with `reason: 'cancelled'`: `committed` would
// make the host run `finalizeNote` and fire an agent turn, and dictation
// never auto-sends — the composer decides that.

import { DICTATION_STREAM_LOST, rawOf, type VoiceFailure } from '@patch/wire';
import { openAudioSession, type AudioSession } from './audioSession.js';

/** The host refused or could not run the stream for a reason the recording cannot be read around (no key, out of credits). */
export class PreviewRefused extends Error {}

export interface DictationPreview {
  /** Feed one frame of 16 kHz PCM16 from the recording already in progress. */
  push(pcm: Int16Array): void;
  /**
   * Streaming engines only (spec/07 § Dictation engines): the user has
   * stopped, so ask the host for the whole dictation and resolve with it. The
   * live words are the transcript, so nothing is uploaded. Rejects if the
   * stream failed or the host does not answer; the session is closed after.
   */
  finish(): Promise<string>;
  /** Close the preview session. Never commits a turn. */
  stop(): void;
}

/**
 * How long a finish waits for the host's answer. The host waits for the last
 * tidy-up (up to Whisper's 20 s request timeout) on top of 6 s of its own, and
 * the user must get the tidied words, not a timeout.
 */
export const FINISH_TIMEOUT_MS = 45_000;

export interface DictationPreviewCallbacks {
  /** An interim transcript of what has been said so far. */
  onPartial(text: string): void;
  /**
   * The live leg is unavailable or has broken. The recording is unaffected and
   * the final transcript will still land; this exists so the failure is seen
   * rather than read as "no partials arrived".
   */
  onPreviewError(message: string, refused?: boolean): void;
}

/** Test seam: substitute the session opener. */
export type OpenSession = typeof openAudioSession;

/**
 * Start the preview leg for an in-flight dictation. Returns synchronously; the
 * token mint and WSS open happen in the background and frames pushed before
 * the socket is up are queued and flushed once it is.
 */
export function startDictationPreview(
  chatId: string,
  callbacks: DictationPreviewCallbacks,
  open: OpenSession = openAudioSession,
): DictationPreview {
  let session: AudioSession | null = null;
  let stopped = false;
  const pending: Int16Array[] = [];
  let finishing: { resolve(text: string): void; reject(err: Error): void } | null = null;
  let finishAsked = false;
  let lastError: string | null = null;
  let refused = false;

  function report(message: string, isRefusal = false): void {
    // Logged as well as surfaced: the surfaced copy is what the user sees,
    // the log is what a later diagnosis reads.
    console.error(`[patch-voice] live dictation preview: ${message}`);
    if (lastError !== null) return;
    lastError = message;
    refused = isRefusal;
    pending.length = 0;
    if (finishing) {
      finishing.reject(failure());
      return;
    }
    callbacks.onPreviewError(message, isRefusal);
  }

  const failure = (): Error => (refused ? new PreviewRefused(lastError!) : new Error(lastError!));

  function send(pcm: Int16Array): void {
    if (lastError !== null) return;
    try {
      session!.sendPcm(pcm);
    } catch (e) {
      report((e as Error).message);
    }
  }

  void (async () => {
    try {
      const s = await open({
        chatId,
        role: 'voice-note',
        withMic: false,
        silent: true,
        callbacks: {
          onTranscriptPartial: (text: string) => {
            if (!stopped) callbacks.onPartial(text);
          },
          // Only a streaming engine answers `finishDictation` with a final.
          // On Whisper none arrives, and the transcript comes back over HTTP.
          onTranscriptFinal: (text: string) => finishing?.resolve(text),
          onTtsStart: () => {},
          onTtsEnd: () => {},
          onBargeIn: () => {},
          onLevel: () => {},
          onError: (message: string) => {
            if (!stopped) report(message);
          },
          onHostError: (f: VoiceFailure) => {
            if (!stopped) report(rawOf(f), !DICTATION_STREAM_LOST.has(f.code));
          },
          onClose: () => {
            if (!stopped && lastError === null)
              report('the live dictation closed before it finished');
          },
        },
      });
      if (stopped) {
        s.end('cancelled');
        return;
      }
      session = s;
      for (const pcm of pending.splice(0)) send(pcm);
      if (finishAsked && lastError === null) s.finishDictation();
    } catch (e) {
      if (!stopped) report((e as Error).message);
    }
  })();

  return {
    push(pcm: Int16Array): void {
      if (stopped || lastError !== null) return;
      if (session) send(pcm);
      else pending.push(pcm);
    },
    finish(): Promise<string> {
      if (stopped) return Promise.reject(new Error('the live dictation was already closed'));
      if (lastError !== null) return Promise.reject(failure());
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('the live dictation did not finish in time')),
          FINISH_TIMEOUT_MS,
        );
        finishing = {
          resolve: (t) => {
            clearTimeout(timer);
            resolve(t);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        };
        finishAsked = true;
        session?.finishDictation();
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      pending.length = 0;
      session?.end('cancelled');
      session = null;
    },
  };
}
