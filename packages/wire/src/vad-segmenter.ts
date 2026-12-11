// Cuts a direct call's microphone into utterances from Silero's per-window
// speech probabilities (spec/07 § Direct calls). No loudness is looked at: the
// model decides what is speech. Every window is either speech (probability at
// or above `threshold`) or quiet, so however high the threshold, an utterance
// always ends once the speaker stops: there is no band between the two that
// holds one open. `minSpeechMs` of speech makes it real, and a stretch that
// never got there is dropped once speech has stopped for `MIN_SILENCE_MS`.
// These are Pipecat's: `start_secs` 0.2, `stop_secs` 0.2 with Smart Turn.
//
// Speech that has stopped for `MIN_SILENCE_MS` calls `onPause` with the
// utterance so far, and the caller (Smart Turn) decides whether to end it with
// `cut` or `flush`. If it does not, `TURN_END_QUIET_MS` of quiet calls `onPause`
// again as `final`: the turn ends whatever Smart Turn thinks (Pipecat Smart
// Turn's `stop_secs`). There is no maximum length.
//
// Time is counted in windows of 512 samples (32 ms), never wall-clock.

import {
  DEFAULT_MIN_SPEECH_MS,
  DEFAULT_TURN_END_QUIET_MS,
  DEFAULT_VAD_THRESHOLD,
  SILERO_WINDOW_MS,
} from './silero-vad.js';

export interface VadSegmenterOptions {
  /** Speech probability at or above which a window is speech. */
  threshold?: number;
  /** Speech shorter than this is not an utterance (and does not stop a reply being read). */
  minSpeechMs?: number;
  /** This much quiet after speech ends the turn whatever the caller said. */
  turnEndQuietMs?: number;
  /** The quiet after speech at which `onPause` first fires. Default `MIN_SILENCE_MS`; Infinity never asks. */
  pauseMs?: number;
  /**
   * Silero has stopped hearing speech (`MIN_SILENCE_MS` of quiet after it).
   * Fires at the stop with the utterance so far, and again with `final` at
   * `turnEndQuietMs`; the caller decides whether it is finished and, if so,
   * ends it with `cut(seq)`. It must end it when `final`.
   */
  onPause: (pcm: Int16Array, seq: number, final: boolean) => void;
}

/** Pipecat's `stop_secs` with Smart Turn: speech has stopped after this much quiet, and speech that never reached `minSpeechMs` is dropped. */
export const MIN_SILENCE_MS = 200;
/** Silero's `speech_pad_ms` default: audio kept either side of the speech. */
export const SPEECH_PAD_MS = 30;

export interface Utterance {
  pcm: Int16Array;
  /** How much of it the model called speech, in ms. */
  speechMs: number;
}

export interface VadSegmenter {
  /** Feed the next 512-sample window and the model's probability for it. */
  push(window: Int16Array, probability: number): void;
  /** True once the speech has lasted `minSpeechMs`, until the utterance ends. */
  readonly speaking: boolean;
  /** How long the model has called this utterance speech so far, in ms. */
  readonly voicedMs: number;
  /** The audio of the utterance so far (empty when none is running). */
  audio(): Int16Array;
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
  const w = SILERO_WINDOW_MS;
  const minSpeechWindows = Math.ceil((opts.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS) / w);
  const minSilenceWindows = Math.ceil(MIN_SILENCE_MS / w);
  const pauseWindows = Math.ceil((opts.pauseMs ?? MIN_SILENCE_MS) / w);
  const turnEndWindows = Math.ceil((opts.turnEndQuietMs ?? DEFAULT_TURN_END_QUIET_MS) / w);
  const padWindows = Math.ceil(SPEECH_PAD_MS / w);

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
    get voicedMs(): number {
      return voiced * w;
    },
    audio() {
      return concat(chunks);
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
          return;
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
      } else {
        quiet++;
      }
      if (!confirmed && quiet >= minSilenceWindows) {
        reset();
        return;
      }
      if (confirmed && !paused && quiet >= pauseWindows) {
        paused = true;
        opts.onPause(concat(chunks), heard, false);
      }
      if (confirmed && quiet === turnEndWindows) opts.onPause(concat(chunks), heard, true);
    },
  };
}
