// voiceRecorder — records mic audio in the browser and flushes it as ONE 16 kHz
// mono WAV clip for the host's Whisper "uploaded clip" path
// (`POST /api/voice/note` and `POST /api/voice/transcribe`).
//
// The whole utterance is captured locally and uploaded once, and the transcript
// comes back in the HTTP response. It deliberately does NOT depend on the host
// streaming a live `audio.transcript_final` back over the (flaky) audio WSS.
// The mic itself belongs to lib/micCapture.ts; this keeps the frames it wants.
// NO FALLBACK: a denied mic or a missing MediaStreamTrackProcessor is surfaced
// to the caller.

import { holdAudio } from './audioHold.js';
import { subscribeMic } from './micCapture.js';
import { pcm16ToWavBlob } from './pcmWav.js';

export interface VoiceRecorderDeps {
  /**
   * Keep the audio for `stop()` to return as a clip (default). A call that only
   * streams through `onPcm` turns it off: an hour's call would otherwise hold
   * an hour of audio in memory for a clip nobody asks for.
   */
  keepClip?: boolean;
}

/** A live recording. The caller stops (→ clip) or cancels (→ discard). */
export interface VoiceRecording {
  /** Register a callback for the input level of each captured buffer (0..1) for the waveform. */
  onLevel(cb: (level: number) => void): void;
  /**
   * Register a callback for each captured buffer as 16 kHz PCM16. This is a TEE
   * off the same capture, not a second one: it is what lets the live-preview
   * session show interim words without opening a second microphone. Audio
   * captured before the callback was registered (the caller was still resolving
   * a chat id, say) is replayed to it first, so the first words are not lost to
   * the preview while they are in the clip.
   */
  onPcm(cb: (pcm: Int16Array) => void): void;
  /** Stop capture and return the recorded clip as a WAV blob. */
  stop(): Promise<Blob>;
  /** Discard the recording without producing a clip. */
  cancel(): void;
}

/** Begin recording the mic. Resolves once capture is running; rejects on permission denial or an unsupported browser. */
export async function startRecording(deps: VoiceRecorderDeps = {}): Promise<VoiceRecording> {
  const keepClip = deps.keepClip ?? true;
  const chunks: Int16Array[] = [];
  let levelCb: ((level: number) => void) | null = null;
  let pcmCb: ((pcm: Int16Array) => void) | null = null;
  /** Frames captured before `onPcm` was registered; handed over, then dropped. */
  let backlog: Int16Array[] | null = [];
  let stopped = false;

  const release = holdAudio();
  let unsubscribe: () => void;
  try {
    unsubscribe = await subscribeMic({
      onFrame: ({ pcm, level }) => {
        if (stopped) return;
        levelCb?.(level);
        if (keepClip) chunks.push(pcm);
        if (pcmCb) pcmCb(pcm);
        else backlog?.push(pcm);
      },
      onError: (err) => console.error('[patch-voice] recording lost the microphone', err),
    });
  } catch (e) {
    release();
    throw e;
  }

  function teardown(): void {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    release();
  }

  return {
    onLevel(cb): void {
      levelCb = cb;
    },
    onPcm(cb): void {
      pcmCb = cb;
      const early = backlog ?? [];
      backlog = null;
      for (const pcm of early) cb(pcm);
    },
    async stop(): Promise<Blob> {
      teardown();
      if (!keepClip) throw new Error('this recording streams only; it keeps no clip');
      const pcm = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        pcm.set(c, at);
        at += c.length;
      }
      return pcm16ToWavBlob(pcm);
    },
    cancel: teardown,
  };
}
