// Splits a continuous 16 kHz PCM16 mic stream into utterances for dictation
// mode (spec/07 § Dictation mode). What is speech is Silero VAD's call, the same
// model, settings (`directCallVadThreshold`, `directCallMinSpeechMs`) and window
// segmenter a direct call uses; no loudness is looked at. Dictation keeps its own
// end of an utterance: `silenceMs` of quiet (`dictationPauseSeconds`), and, when
// asked for, a shorter `pauseMs` at which the caller can check whether the
// speaker has finished (Smart Turn).
//
// Windows are judged by the VAD strictly in order. A VAD that fails is reported
// once through `onError`, naming it, and nothing after that is judged: no other
// rule decides what is speech.

import type { DirectVad } from './direct-call-runtime.js';
import { directCallVadSettings, SILERO_WINDOW } from './silero-vad.js';
import { createVadSegmenter } from './vad-segmenter.js';

export interface DictationSegmenterOptions {
  vad: DirectVad;
  /** Silero's speech threshold (`directCallVadThreshold`). */
  threshold?: number | undefined;
  /** The shortest real speech (`directCallMinSpeechMs`). */
  minSpeechMs?: number | undefined;
  /** Quiet this long after speech ends the utterance (`dictationPauseSeconds`). */
  silenceMs: number;
  /** A shorter quiet at which `onPause` asks whether the speaker has finished. Absent: never asked. */
  pauseMs?: number;
  /** Fires once per quiet stretch with the utterance so far; the caller ends it with `cut(seq)`. */
  onPause?: (pcm: Int16Array, seq: number) => void;
  /** An utterance ended by `silenceMs`. */
  onUtterance: (pcm: Int16Array) => void;
  /** Speech has lasted long enough to be real; `pcm` is the utterance so far. */
  onSpeechStart?: (pcm: Int16Array) => void;
  /** Each following window of the utterance, in order. */
  onSpeechAudio?: (window: Int16Array) => void;
  /** The utterance ended, by any route, or was dropped. */
  onSpeechEnd?: () => void;
  onError: (e: Error) => void;
}

/**
 * Dictation's speech settings: its own end of an utterance, and the direct
 * call's Silero threshold and minimum speech, so one setting serves both.
 */
export function dictationSpeechSettings(prefs: {
  dictationPauseSeconds: number;
  directCallVadThreshold?: number | undefined;
  directCallMinSpeechMs?: number | undefined;
}): { silenceMs: number; threshold: number; minSpeechMs: number } {
  const { threshold, minSpeechMs } = directCallVadSettings(prefs);
  return { silenceMs: prefs.dictationPauseSeconds * 1000, threshold, minSpeechMs };
}

export interface DictationSegmenter {
  /** Feed the mic's next buffer (any length). */
  push(pcm: Int16Array): void;
  /** True once the speech has lasted `minSpeechMs`, until the utterance ends. */
  readonly speaking: boolean;
  /** End the utterance now, unless speech has been heard since the pause numbered `seq`. */
  cut(seq: number): Int16Array | null;
  /** Judge what is still waiting, then end the utterance whatever came before (null if it was not speech). */
  flush(): Promise<Int16Array | null>;
}

export function createDictationSegmenter(opts: DictationSegmenterOptions): DictationSegmenter {
  let carry = new Int16Array(0);
  let chain: Promise<void> = Promise.resolve();
  let failed = false;
  let was = false;

  function sync(): void {
    if (was === seg.speaking) return;
    was = seg.speaking;
    if (!was) opts.onSpeechEnd?.();
  }

  const seg = createVadSegmenter({
    ...(opts.threshold !== undefined ? { threshold: opts.threshold } : {}),
    ...(opts.minSpeechMs !== undefined ? { minSpeechMs: opts.minSpeechMs } : {}),
    turnEndQuietMs: opts.silenceMs,
    pauseMs: opts.pauseMs ?? Infinity,
    onPause: (pcm, seq, final) => {
      if (final) {
        const u = seg.cut(seq);
        if (u) opts.onUtterance(u.pcm);
        return;
      }
      opts.onPause?.(pcm, seq);
    },
  });

  function judge(window: Int16Array): void {
    chain = chain.then(async () => {
      if (failed) return;
      let p: number;
      try {
        p = await opts.vad.probability(window);
      } catch (e) {
        failed = true;
        opts.onError(new Error(`${opts.vad.label} failed — ${(e as Error).message}`));
        return;
      }
      seg.push(window, p);
      if (seg.speaking) {
        if (was) opts.onSpeechAudio?.(window);
        else {
          was = true;
          opts.onSpeechStart?.(seg.audio());
        }
      }
      sync();
    });
  }

  opts.vad.reset();

  const out: DictationSegmenter = {
    get speaking(): boolean {
      return seg.speaking;
    },
    push(pcm) {
      let buf = pcm;
      if (carry.length > 0) {
        buf = new Int16Array(carry.length + pcm.length);
        buf.set(carry, 0);
        buf.set(pcm, carry.length);
      }
      let at = 0;
      for (; at + SILERO_WINDOW <= buf.length; at += SILERO_WINDOW)
        judge(buf.slice(at, at + SILERO_WINDOW));
      carry = buf.slice(at);
    },
    cut(seq) {
      const u = seg.cut(seq);
      sync();
      return u ? u.pcm : null;
    },
    async flush() {
      await chain;
      const u = seg.flush();
      sync();
      return u ? u.pcm : null;
    },
  };
  return out;
}
