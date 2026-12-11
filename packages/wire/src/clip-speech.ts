// Whether a stretch of audio held speech, for meeting capture (spec/14 § Meeting).
// The audio is judged by Silero VAD, window by window, the model and the segmenter
// (threshold, minimum speech) a direct call and dictation use; no loudness is
// looked at. A stretch has speech when the segmenter confirmed at least one
// utterance in it.
//
// Windows are judged strictly in order, and `take` is one more step of that
// order, so audio pushed after `take` is never counted in its answer. A VAD that
// fails is reported once through `onError`, naming it, and every later `take`
// rejects: no other rule decides what is speech.

import type { DirectVad } from './direct-call-runtime.js';
import { SILERO_WINDOW } from './silero-vad.js';
import { createVadSegmenter, MIN_SILENCE_MS } from './vad-segmenter.js';

export interface ClipSpeechOptions {
  vad: DirectVad;
  /** Silero's speech threshold (`directCallVadThreshold`). */
  threshold?: number | undefined;
  /** The shortest real speech (`directCallMinSpeechMs`). */
  minSpeechMs?: number | undefined;
  onError: (e: Error) => void;
}

export interface ClipSpeech {
  /** Feed the next audio of the stream (any length). */
  push(pcm: Int16Array): void;
  /** Whether the audio pushed since the last `take` held speech. Starts the next stretch. */
  take(): Promise<boolean>;
  /** Release the VAD stream. */
  close(): void;
}

export function createClipSpeech(opts: ClipSpeechOptions): ClipSpeech {
  let carry = new Int16Array(0);
  let chain: Promise<void> = Promise.resolve();
  let failure: Error | null = null;
  let heard = false;

  const seg = createVadSegmenter({
    ...(opts.threshold !== undefined ? { threshold: opts.threshold } : {}),
    ...(opts.minSpeechMs !== undefined ? { minSpeechMs: opts.minSpeechMs } : {}),
    pauseMs: Infinity,
    turnEndQuietMs: MIN_SILENCE_MS,
    onPause: (_pcm, seq, final) => {
      if (final && seg.cut(seq)) heard = true;
    },
  });

  async function judge(window: Int16Array): Promise<void> {
    if (failure) return;
    try {
      seg.push(window, await opts.vad.probability(window));
    } catch (e) {
      failure = new Error(`${opts.vad.label} failed — ${(e as Error).message}`);
      opts.onError(failure);
    }
  }

  opts.vad.reset();

  return {
    push(pcm) {
      let buf = pcm;
      if (carry.length > 0) {
        buf = new Int16Array(carry.length + pcm.length);
        buf.set(carry, 0);
        buf.set(pcm, carry.length);
      }
      let at = 0;
      for (; at + SILERO_WINDOW <= buf.length; at += SILERO_WINDOW) {
        const window = buf.slice(at, at + SILERO_WINDOW);
        chain = chain.then(() => judge(window));
      }
      carry = buf.slice(at);
    },
    take() {
      // The tail shorter than a window is judged too, padded with silence.
      const rest = carry;
      carry = new Int16Array(0);
      const result = chain.then(async () => {
        if (rest.length > 0) {
          const window = new Int16Array(SILERO_WINDOW);
          window.set(rest);
          await judge(window);
        }
        if (failure) throw failure;
        if (seg.flush()) heard = true;
        const out = heard;
        heard = false;
        return out;
      });
      chain = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    close() {
      chain = chain.then(() => opts.vad.close?.());
    },
  };
}
