// Cuts a direct call's microphone into utterances from Silero's per-window
// speech probabilities (spec/07 § Direct calls). No loudness is looked at: the
// model decides what is speech. The rules are Silero's own (`get_speech_timestamps`):
//
//   speech starts at a window whose probability is at or above `threshold`;
//   quiet is a window under `threshold - 0.15` (windows between the two leave
//   the quiet count alone); `minSpeechMs` of speech makes it real, and a stretch
//   that never got there is dropped once speech has stopped for `MIN_SILENCE_MS`.
//
// Time is counted in windows of 512 samples (32 ms), never wall-clock.

import {
  DEFAULT_MIN_SPEECH_MS,
  DEFAULT_VAD_THRESHOLD,
  SILERO_WINDOW_MS,
  VAD_NEGATIVE_MARGIN,
} from './silero-vad.js';

export interface VadSegmenterOptions {
  /** Speech probability at or above which a window is speech. */
  threshold?: number;
  /** Speech shorter than this is not an utterance (and does not stop a reply being read). */
  minSpeechMs?: number;
  /** Quiet this long after speech ends the utterance. */
  silenceMs: number;
  /** An utterance still running at this length is flushed anyway. */
  maxUtteranceMs?: number;
  /**
   * A shorter quiet after speech at which to ask whether the speaker has
   * finished. Fires `onPause` once per quiet stretch with the utterance so far.
   */
  pauseMs?: number;
  onPause?: (pcm: Int16Array, seq: number) => void;
}

/** Silero's `min_silence_duration_ms` default: speech that never reached `minSpeechMs` is dropped after this much quiet. */
export const MIN_SILENCE_MS = 100;
/** Silero's `speech_pad_ms` default: audio kept either side of the speech. */
export const SPEECH_PAD_MS = 30;

export interface Utterance {
  pcm: Int16Array;
  /** How much of it the model called speech, in ms. */
  speechMs: number;
}

export interface VadSegmenter {
  /** Feed the next 512-sample window and the model's probability for it. */
  push(window: Int16Array, probability: number): Utterance | null;
  /** True once the speech has lasted `minSpeechMs`, until the utterance ends. */
  readonly speaking: boolean;
  /** End the utterance now, unless speech has been heard since the pause numbered `seq`. */
  cut(seq: number): Utterance | null;
  /** End the utterance now whatever came before (null if it was not speech). */
  flush(): Utterance | null;
}

function concat(chunks: Int16Array[]): Int16Array {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Int16Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function createVadSegmenter(opts: VadSegmenterOptions): VadSegmenter {
  const threshold = opts.threshold ?? DEFAULT_VAD_THRESHOLD;
  const negThreshold = Math.max(threshold - VAD_NEGATIVE_MARGIN, 0.01);
  const w = SILERO_WINDOW_MS;
  const minSpeechWindows = Math.ceil((opts.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS) / w);
  const minSilenceWindows = Math.ceil(MIN_SILENCE_MS / w);
  const padWindows = Math.ceil(SPEECH_PAD_MS / w);
  const silenceWindows = Math.ceil(opts.silenceMs / w);
  const maxWindows = Math.ceil((opts.maxUtteranceMs ?? 120_000) / w);
  const pauseWindows = opts.pauseMs === undefined ? Infinity : Math.ceil(opts.pauseMs / w);

  let pad: Int16Array[] = [];
  let chunks: Int16Array[] = [];
  let active = false; // a stretch of speech has started
  let voiced = 0; // windows at or above the threshold in this utterance
  let quiet = 0; // trailing quiet windows
  let confirmed = false; // voiced has reached the minimum
  let heard = 0; // speech windows across the session, so a pause can be named by it
  let paused = false;

  function reset(): void {
    chunks = [];
    active = false;
    voiced = 0;
    quiet = 0;
    confirmed = false;
    paused = false;
  }
  function finish(): Utterance | null {
    const out = confirmed ? { pcm: concat(chunks), speechMs: voiced * w } : null;
    reset();
    return out;
  }

  return {
    get speaking(): boolean {
      return confirmed;
    },
    cut(seq) {
      if (!confirmed || seq !== heard) return null;
      return finish();
    },
    flush() {
      return active ? finish() : null;
    },
    push(window, probability) {
      const isSpeech = probability >= threshold;
      if (!active) {
        if (!isSpeech) {
          pad.push(window);
          if (pad.length > padWindows) pad.shift();
          return null;
        }
        active = true;
        chunks = pad;
        pad = [];
      }
      chunks.push(window);
      if (isSpeech) {
        voiced++;
        heard++;
        quiet = 0;
        paused = false;
        if (voiced >= minSpeechWindows) confirmed = true;
      } else if (probability < negThreshold) {
        quiet++;
      }
      if (!confirmed && quiet >= minSilenceWindows) {
        reset();
        return null;
      }
      if (quiet >= silenceWindows || chunks.length >= maxWindows) return finish();
      if (confirmed && !paused && quiet >= pauseWindows) {
        paused = true;
        opts.onPause?.(concat(chunks), heard);
      }
      return null;
    },
  };
}
