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

import { createLiveLeg, samplesFrom, usePresenceStore, type LegSocket } from '@patch/client';
import { rawOf, type VoiceFailure } from '@patch/wire';
import { openAudioSession, type AudioSession } from './audioSession.js';

export interface DictationPreview {
  /** Feed one frame of 16 kHz PCM16 from the recording already in progress. */
  push(pcm: Int16Array): void;
  /**
   * Streaming engines only (spec/07 § Dictation engines): the user has
   * stopped, so ask the host for the whole dictation and resolve with it. The
   * live words are the transcript, so nothing is uploaded. Rejects when the
   * live words cannot vouch for all of it (`tail()` then says from where the
   * recording is to be read); the session is closed after.
   */
  finish(): Promise<string>;
  /**
   * After a `finish` that rejected: the recording is read from sample `from`, and `prefix` (the words the host had
   * settled before it) leads the words read. Null when the live words never settled anything, or did not fail.
   */
  tail?(): { from: number; prefix: string } | null;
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
  onPreviewError(message: string, failure?: VoiceFailure): void;
  /** The live words are back after a drop (a streaming engine carries on from the words the host settled). */
  onPreviewBack?(): void;
}

/** Test seam: substitute the session opener. */
export type OpenSession = typeof openAudioSession;

/** What a stopped leg was told: a host's coded error, or the surface's own sentence. */
interface Lost {
  message: string;
  failure?: VoiceFailure;
}

/** The app's link to the host: up now, and told when it comes back. */
const appLink = {
  isUp: (): boolean => usePresenceStore.getState().connection === 'connected',
  onUp: (cb: () => void): (() => void) =>
    usePresenceStore.subscribe((s, prev) => {
      if (s.connection === 'connected' && prev.connection !== 'connected') cb();
    }),
};

/**
 * Start the preview leg for an in-flight dictation. Returns synchronously; the
 * token mint and WSS open happen in the background and frames pushed before
 * the socket is up are queued and flushed once it is. With `resume` (a
 * streaming engine) a socket that drops is opened again from the words the
 * host settled; without it a drop only stops the live words.
 */
export function startDictationPreview(
  chatId: string,
  callbacks: DictationPreviewCallbacks,
  open: OpenSession = openAudioSession,
  resume = false,
): DictationPreview {
  const chunks: Int16Array[] = [];
  let stopped = false;
  let tail: { from: number; prefix: string } | null = null;
  let lastLost: string | null = null;

  function openSocket(
    frames: Parameters<Parameters<typeof createLiveLeg>[0]['open']>[0],
  ): LegSocket {
    let session: AudioSession | null = null;
    let closed = false;
    let finishAsked = false;
    const pending: Int16Array[] = [];
    const lost = (message: string, failure?: VoiceFailure): void => {
      if (closed) return;
      console.error(`[patch-voice] live dictation preview: ${message}`);
      lastLost = message;
      frames.onLost(
        { message, ...(failure ? { failure } : {}) } satisfies Lost,
        failure === undefined && resume && session?.resumable !== false,
      );
    };
    void (async () => {
      try {
        const s = await open({
          chatId,
          role: 'voice-note',
          withMic: false,
          silent: true,
          ...(resume ? { resumable: true } : {}),
          callbacks: {
            onTranscriptPartial: frames.onPartial,
            // Only a streaming engine answers `finishDictation` with a final.
            // On Whisper none arrives, and the transcript comes back over HTTP.
            onTranscriptFinal: (text: string) => frames.onFinal(text),
            onDictationConfirmed: frames.onConfirmed,
            onTtsStart: () => {},
            onTtsEnd: () => {},
            onBargeIn: () => {},
            onLevel: () => {},
            onError: (message: string) => lost(message),
            onHostError: (f: VoiceFailure) => lost(rawOf(f), f),
            onClose: () => lost('the live dictation closed before it finished'),
          },
        });
        if (closed) {
          s.end('cancelled');
          return;
        }
        session = s;
        try {
          for (const pcm of pending.splice(0)) s.sendPcm(pcm);
          if (finishAsked) s.finishDictation();
        } catch (e) {
          lost((e as Error).message);
        }
      } catch (e) {
        lost((e as Error).message);
      }
    })();
    return {
      send(pcm) {
        if (closed) return;
        if (!session) pending.push(pcm);
        else
          try {
            session.sendPcm(pcm);
          } catch (e) {
            lost((e as Error).message);
          }
      },
      finish() {
        finishAsked = true;
        session?.finishDictation();
      },
      close() {
        if (closed) return;
        closed = true;
        pending.length = 0;
        session?.end('cancelled');
        session = null;
      },
    };
  }

  const leg = createLiveLeg({
    open: openSocket,
    audioFrom: (from) => samplesFrom(chunks, from),
    captured: () => chunks.reduce((n, c) => n + c.length, 0),
    link: appLink,
    onWords: (text) => {
      if (!stopped) callbacks.onPartial(text);
    },
    onStopped: (f) => {
      if (stopped) return;
      const lost = f as Lost | string;
      if (typeof lost === 'string') callbacks.onPreviewError(lost);
      else callbacks.onPreviewError(lost.message, lost.failure);
    },
    onBack: () => {
      if (!stopped) callbacks.onPreviewBack?.();
    },
  });

  return {
    push(pcm: Int16Array): void {
      if (stopped) return;
      chunks.push(pcm);
      leg.push(pcm);
    },
    async finish(): Promise<string> {
      if (stopped) throw new Error('the live dictation was already closed');
      const result = await leg.finish(FINISH_TIMEOUT_MS);
      if (result.kind === 'text') return result.text;
      tail = result.from > 0 ? { from: result.from, prefix: result.prefix } : null;
      throw new Error(lastLost ?? 'the live dictation could not vouch for all of it');
    },
    tail: () => tail,
    stop(): void {
      if (stopped) return;
      stopped = true;
      leg.close();
    },
  };
}
