import { describe, expect, it, vi } from 'vitest';
import { createVadSegmenter, MIN_SILENCE_MS, type Utterance } from '../src/vad-segmenter.js';
import { DEFAULT_SHARED_SETTINGS, SharedSettings } from '../src/events.js';
import { directCallTurnComplete } from '../src/smart-turn.js';
import {
  createSileroStepper,
  DEFAULT_END_BAND,
  DEFAULT_TURN_END_QUIET_MS,
  directCallVadSettings,
  SILERO_WINDOW,
  sttLogprobThreshold,
  sttNoSpeechThreshold,
} from '../src/silero-vad.js';

const W = SILERO_WINDOW;
const win = (v = 1): Int16Array => new Int16Array(W).fill(v);
/** A segmenter that records each stop of speech and, when `finished`, ends the utterance at it. */
function make(opts: { threshold?: number; minSpeechMs?: number; finished?: boolean } = {}) {
  const pauses: number[] = [];
  const cuts: Utterance[] = [];
  const seg = createVadSegmenter({
    ...(opts.threshold === undefined ? {} : { threshold: opts.threshold }),
    ...(opts.minSpeechMs === undefined ? {} : { minSpeechMs: opts.minSpeechMs }),
    onPause: (_pcm, seq) => {
      pauses.push(seq);
      if (opts.finished) {
        const u = seg.cut(seq);
        if (u) cuts.push(u);
      }
    },
  });
  return { seg, pauses, cuts };
}
/** Feed `n` windows with probability `p`. */
function feed(seg: ReturnType<typeof createVadSegmenter>, n: number, p: number): void {
  for (let i = 0; i < n; i++) seg.push(win(p > 0.3 ? 7 : 0), p);
}
// 32 ms per window.
const ms = (m: number): number => Math.ceil(m / 32);

describe('VAD segmenter pauseMs and audio', () => {
  it('asks at pauseMs instead of the default stop, and audio() is the utterance so far', () => {
    const pauses: number[] = [];
    const seg = createVadSegmenter({
      pauseMs: 700,
      onPause: (_p, seq, final) => !final && pauses.push(seq),
    });
    feed(seg, ms(400), 0.9);
    feed(seg, ms(400), 0.1);
    expect(pauses).toEqual([]);
    feed(seg, ms(400), 0.1);
    expect(pauses).toHaveLength(1);
    expect(seg.audio().length).toBeGreaterThan(ms(400) * W);
    seg.flush();
    expect(seg.audio().length).toBe(0);
  });
  it('pauseMs Infinity never asks', () => {
    const pauses: number[] = [];
    const seg = createVadSegmenter({
      pauseMs: Infinity,
      onPause: (_p, seq, final) => !final && pauses.push(seq),
    });
    feed(seg, ms(400), 0.9);
    feed(seg, ms(1500), 0.1);
    expect(pauses).toEqual([]);
  });
});

describe('VAD segmenter', () => {
  it('speech is what the model says: loud audio with a low probability is not speech', () => {
    const { seg, pauses } = make();
    feed(seg, ms(3000), 0.1);
    expect(pauses).toEqual([]);
    expect(seg.speaking).toBe(false);
  });

  it('no maximum length; quiet asks at the stop, then ends the turn at 3 s whatever the caller said', () => {
    const finals: boolean[] = [];
    const seg = createVadSegmenter({ onPause: (_p, _s, final) => finals.push(final) });
    feed(seg, 5, 0.01);
    feed(seg, ms(150_000), 0.9);
    expect(seg.speaking).toBe(true);
    feed(seg, ms(DEFAULT_TURN_END_QUIET_MS) - 1, 0.01);
    expect(finals).toEqual([false]);
    feed(seg, 1, 0.01);
    expect(finals).toEqual([false, true]);
    feed(seg, ms(60_000), 0.01);
    expect(finals).toEqual([false, true]);
  });

  it('the turn-end quiet is the setting', () => {
    const finals: boolean[] = [];
    const seg = createVadSegmenter({
      turnEndQuietMs: 1000,
      onPause: (_p, _s, final) => finals.push(final),
    });
    feed(seg, ms(600), 0.9);
    feed(seg, ms(1000) - 1, 0.01);
    expect(finals).toEqual([false]);
    feed(seg, 1, 0.01);
    expect(finals).toEqual([false, true]);
  });

  it('with the quiet off only the caller ends a turn, however long the quiet', () => {
    const finals: boolean[] = [];
    const seg = createVadSegmenter({
      turnEndQuietMs: Infinity,
      onPause: (_p, _s, final) => finals.push(final),
    });
    feed(seg, ms(600), 0.9);
    feed(seg, ms(600_000), 0.01);
    expect(finals).toEqual([false]);
    expect(seg.speaking).toBe(true);
  });

  it('a quiet or pause of 0 ms acts at the first quiet window, not on every window of speech', () => {
    const finals: boolean[] = [];
    const seg = createVadSegmenter({
      turnEndQuietMs: 0,
      pauseMs: 0,
      onPause: (_p, _s, final) => finals.push(final),
    });
    feed(seg, ms(600), 0.9);
    expect(finals).toEqual([]);
    feed(seg, 1, 0.01);
    expect(finals).toEqual([false, true]);
  });

  it('asks at the stop of speech (200 ms of quiet), not after a fixed longer wait', () => {
    const { seg, pauses } = make();
    feed(seg, ms(1000), 0.9);
    feed(seg, ms(MIN_SILENCE_MS) - 1, 0.01);
    expect(pauses).toEqual([]);
    feed(seg, 1, 0.01);
    expect(pauses).toHaveLength(1);
  });

  it('the pause holds what was heard, with the speech length', () => {
    const { seg, cuts } = make({ finished: true });
    feed(seg, 5, 0.01);
    feed(seg, ms(1000), 0.9);
    expect(seg.speaking).toBe(true);
    feed(seg, ms(200), 0.01);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.speechMs).toBeGreaterThanOrEqual(1000);
    expect(cuts[0]!.speechMs).toBeLessThan(1100);
    expect(seg.speaking).toBe(false);
  });

  it('starts where the speech rose past the end band, so a soft first word is kept, and keeps nothing before it', () => {
    const { seg, cuts } = make({ threshold: 0.8, finished: true });
    feed(seg, ms(2000), 0.01); // quiet before: not kept
    feed(seg, 3, 0.7); // the soft onset: under the threshold, over the band
    feed(seg, ms(500), 0.9);
    feed(seg, ms(200), 0.01);
    expect(cuts[0]!.pcm.length / W).toBe(3 + ms(500) + ms(MIN_SILENCE_MS));
  });

  it('a rise that falls back under the band before reaching the threshold is not kept', () => {
    const { seg, cuts } = make({ threshold: 0.8, finished: true });
    feed(seg, 3, 0.7);
    feed(seg, 1, 0.3);
    feed(seg, ms(500), 0.9);
    feed(seg, ms(200), 0.01);
    expect(cuts[0]!.pcm.length / W).toBe(ms(500) + ms(MIN_SILENCE_MS));
  });

  it('the threshold is the setting: 0.6 is speech at 0.5 and not at 0.7', () => {
    const low = make({ threshold: 0.5 });
    feed(low.seg, ms(500), 0.6);
    expect(low.seg.speaking).toBe(true);
    const high = make({ threshold: 0.7 });
    feed(high.seg, ms(500), 0.6);
    expect(high.seg.speaking).toBe(false);
  });

  it('speech shorter than the minimum is dropped once it stops, and never counts as speaking', () => {
    const { seg, pauses, cuts } = make({ minSpeechMs: 250, finished: true });
    feed(seg, 4, 0.9); // 128 ms
    expect(seg.speaking).toBe(false);
    feed(seg, 10, 0.01);
    expect(pauses).toEqual([]);
    // The click is gone: what follows starts afresh and is not glued to it.
    feed(seg, ms(300), 0.9);
    expect(seg.speaking).toBe(true);
    feed(seg, ms(200), 0.01);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.speechMs).toBeLessThan(400);
  });

  it('the minimum speech is the setting', () => {
    const { seg } = make({ minSpeechMs: 100 });
    feed(seg, 4, 0.9);
    expect(seg.speaking).toBe(true);
  });

  it('a soft syllable just under the threshold is not a pause: Smart Turn is not asked mid-sentence', () => {
    const { seg, pauses, cuts } = make({ threshold: 0.8, finished: true });
    feed(seg, ms(600), 0.95);
    feed(seg, ms(400), 0.7); // softer, still speech by Silero's end rule
    feed(seg, ms(600), 0.95);
    expect(pauses).toEqual([]);
    feed(seg, ms(MIN_SILENCE_MS), 0.01);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]!.speechMs).toBeGreaterThanOrEqual(1200);
  });

  it.each([0.5, 0.8, 0.95])(
    'at threshold %s quiet below the end band after speech asks within the pause',
    (threshold) => {
      const { seg, pauses, cuts } = make({ threshold, finished: true });
      feed(seg, ms(600), Math.min(threshold + 0.04, 1));
      expect(seg.speaking).toBe(true);
      const below = threshold - DEFAULT_END_BAND - 0.01;
      feed(seg, ms(MIN_SILENCE_MS) - 1, below);
      expect(pauses).toEqual([]);
      feed(seg, 1, below);
      expect(pauses).toHaveLength(1);
      expect(cuts).toHaveLength(1);
      expect(seg.speaking).toBe(false);
    },
  );

  it.each([0.1, 0.5, 0.8, 0.95])(
    'at threshold %s noise held just under it still ends the turn at the turn end',
    (threshold) => {
      const finals: boolean[] = [];
      const seg = createVadSegmenter({ threshold, onPause: (_p, _s, f) => finals.push(f) });
      feed(seg, ms(600), Math.min(threshold + 0.04, 1));
      feed(seg, ms(DEFAULT_TURN_END_QUIET_MS) - 1, threshold - 0.01);
      expect(finals).toEqual([]);
      feed(seg, 1, threshold - 0.01);
      expect(finals).toEqual([true]);
    },
  );

  it('the end band is the caller’s: with none, anything under the threshold is quiet', () => {
    const pauses: number[] = [];
    const seg = createVadSegmenter({
      threshold: 0.5,
      endBand: 0,
      onPause: (_p, seq, final) => {
        if (!final) pauses.push(seq);
      },
    });
    feed(seg, ms(600), 0.9);
    feed(seg, ms(MIN_SILENCE_MS), 0.49);
    expect(pauses).toHaveLength(1);
  });

  it('asks once per stop of speech, and cut ends it', () => {
    const { seg, pauses } = make();
    feed(seg, ms(600), 0.9);
    feed(seg, ms(2000), 0.01);
    expect(pauses).toHaveLength(1);
    expect(seg.cut(pauses[0]!)).not.toBeNull();
    expect(seg.speaking).toBe(false);
  });

  it('not finished: keeps listening and the next stop of speech asks again, with everything so far', () => {
    const { seg, pauses } = make();
    feed(seg, ms(600), 0.9);
    feed(seg, ms(300), 0.01);
    feed(seg, ms(600), 0.9);
    feed(seg, ms(300), 0.01);
    expect(pauses).toHaveLength(2);
    expect(pauses[1]).toBeGreaterThan(pauses[0]!);
    expect(seg.speaking).toBe(true);
    const u = seg.cut(pauses[1]!);
    expect(u!.speechMs).toBeGreaterThanOrEqual(1200);
  });

  it('a late verdict does not cut speech that resumed', () => {
    const { seg, pauses } = make();
    feed(seg, ms(600), 0.9);
    feed(seg, ms(700), 0.01);
    feed(seg, 3, 0.9);
    expect(seg.cut(pauses[0]!)).toBeNull();
    expect(seg.speaking).toBe(true);
  });

  it('flush ends what was heard; nothing heard is null', () => {
    const { seg } = make();
    expect(seg.flush()).toBeNull();
    feed(seg, ms(600), 0.9);
    expect(seg.flush()).not.toBeNull();
  });
});

describe('Silero stepper', () => {
  it('prefixes each window with the last 64 samples of the one before and carries the state', async () => {
    const seen: Array<{ input: Float32Array; state: Float32Array }> = [];
    const run = vi.fn(async (input: Float32Array, state: Float32Array) => {
      seen.push({ input: input.slice(), state: state.slice() });
      return { probability: 0.5, state: Float32Array.from(state, () => seen.length) };
    });
    const s = createSileroStepper(run);
    await s.probability(new Int16Array(W).fill(16384));
    await s.probability(new Int16Array(W).fill(-16384));
    expect(seen[0]!.input).toHaveLength(576);
    expect(seen[0]!.input[0]).toBe(0);
    expect(seen[0]!.input[64]).toBeCloseTo(0.5);
    expect(seen[1]!.input[0]).toBeCloseTo(0.5);
    expect(seen[1]!.input[64]).toBeCloseTo(-0.5);
    expect(seen[0]!.state[0]).toBe(0);
    expect(seen[1]!.state[0]).toBe(1);
    s.reset();
    await s.probability(new Int16Array(W));
    expect(seen[2]!.input[0]).toBe(0);
    expect(seen[2]!.state[0]).toBe(0);
  });

  it('refuses a window of the wrong size and a model with no probability', async () => {
    const s = createSileroStepper(async (_i, state) => ({ probability: NaN, state }));
    await expect(s.probability(new Int16Array(100))).rejects.toThrow(/512/);
    await expect(s.probability(new Int16Array(W))).rejects.toThrow(/no probability/);
  });
});

describe('direct-call speech settings', () => {
  it('absent settings are Pipecat’s defaults', () => {
    expect(directCallVadSettings({})).toEqual({
      threshold: 0.7,
      minSpeechMs: 200,
      interruptMinSpeechMs: 200,
      turnEndQuietMs: 3000,
      pauseMs: 200,
      endBand: 0.15,
    });
    expect(
      directCallVadSettings({ directCallVadThreshold: 0.7, directCallMinSpeechMs: 100 }),
    ).toMatchObject({
      threshold: 0.7,
      minSpeechMs: 100,
    });
  });

  it('the quiet timer off is no quiet at all, and keeps its milliseconds for when it is back on', () => {
    expect(directCallVadSettings({ directCallTurnEndQuietEnabled: false }).turnEndQuietMs).toBe(
      Infinity,
    );
    expect(
      directCallVadSettings({ directCallTurnEndQuietEnabled: true, directCallTurnEndQuietMs: 5000 })
        .turnEndQuietMs,
    ).toBe(5000);
  });
});

describe('direct-call speech preferences on the wire', () => {
  it('round-trip, absent from a build that predates them, and out-of-range values are refused', () => {
    expect(DEFAULT_SHARED_SETTINGS.directCallVadThreshold).toBeUndefined();
    expect(SharedSettings.parse(DEFAULT_SHARED_SETTINGS)).toEqual(DEFAULT_SHARED_SETTINGS);
    const set = {
      ...DEFAULT_SHARED_SETTINGS,
      directCallVadThreshold: 0.7,
      directCallMinSpeechMs: 400,
    };
    expect(SharedSettings.parse(JSON.parse(JSON.stringify(set)))).toEqual(set);
    expect(SharedSettings.safeParse({ ...set, directCallVadThreshold: 1.5 }).success).toBe(false);
    expect(SharedSettings.safeParse({ ...set, directCallMinSpeechMs: -1 }).success).toBe(false);
    expect(SharedSettings.safeParse({ ...set, directCallMinSpeechMs: 0 }).success).toBe(true);
    expect(SharedSettings.safeParse({ ...set, directCallPauseMs: 600_000 }).success).toBe(true);
    const banded = { ...set, directCallEndBand: 0 };
    expect(SharedSettings.parse(JSON.parse(JSON.stringify(banded)))).toEqual(banded);
    expect(SharedSettings.safeParse({ ...set, directCallEndBand: 1.5 }).success).toBe(false);
  });

  it('the no-speech threshold: absent is Whisper’s 0.6, it round-trips, and out-of-range is refused', () => {
    expect(DEFAULT_SHARED_SETTINGS.sttNoSpeechThreshold).toBeUndefined();
    expect(sttNoSpeechThreshold({})).toBe(0.6);
    expect(sttNoSpeechThreshold({ sttNoSpeechThreshold: 0.4 })).toBe(0.4);
    const set = { ...DEFAULT_SHARED_SETTINGS, sttNoSpeechThreshold: 0.4 };
    expect(SharedSettings.parse(JSON.parse(JSON.stringify(set)))).toEqual(set);
    expect(SharedSettings.safeParse({ ...set, sttNoSpeechThreshold: 1.5 }).success).toBe(false);
    expect(SharedSettings.safeParse({ ...set, sttNoSpeechThreshold: -0.01 }).success).toBe(false);
    expect(SharedSettings.safeParse({ ...set, sttNoSpeechThreshold: 0 }).success).toBe(true);
  });

  it('the word-confidence threshold: absent is Whisper’s -1, it round-trips, and out-of-range is refused', () => {
    expect(DEFAULT_SHARED_SETTINGS.sttLogprobThreshold).toBeUndefined();
    expect(sttLogprobThreshold({})).toBe(-1);
    expect(sttLogprobThreshold({ sttLogprobThreshold: -0.8 })).toBe(-0.8);
    const set = { ...DEFAULT_SHARED_SETTINGS, sttLogprobThreshold: -0.8 };
    expect(SharedSettings.parse(JSON.parse(JSON.stringify(set)))).toEqual(set);
    expect(SharedSettings.safeParse({ ...set, sttLogprobThreshold: 0.1 }).success).toBe(false);
    expect(SharedSettings.safeParse({ ...set, sttLogprobThreshold: -5 }).success).toBe(true);
  });

  it('the finished threshold: absent is Smart Turn’s 0.5, it round-trips, and out-of-range is refused', () => {
    expect(DEFAULT_SHARED_SETTINGS.directCallTurnComplete).toBeUndefined();
    expect(directCallTurnComplete({})).toBe(0.5);
    expect(directCallTurnComplete({ directCallTurnComplete: 0.7 })).toBe(0.7);
    const set = { ...DEFAULT_SHARED_SETTINGS, directCallTurnComplete: 0.7 };
    expect(SharedSettings.parse(JSON.parse(JSON.stringify(set)))).toEqual(set);
    expect(SharedSettings.safeParse({ ...set, directCallTurnComplete: 1.5 }).success).toBe(false);
    expect(SharedSettings.safeParse({ ...set, directCallTurnComplete: 0 }).success).toBe(true);
  });
});

describe('vad segmenter trace', () => {
  it('reports where speech began and speech that never reached the minimum', () => {
    const started: number[] = [];
    const dropped: number[] = [];
    const seg = createVadSegmenter({
      minSpeechMs: 320,
      onPause: () => {},
      onSpeechStart: (p) => started.push(p),
      onDiscard: (speechMs) => dropped.push(speechMs),
    });
    feed(seg, 2, 0.9);
    feed(seg, 20, 0);
    expect(started).toEqual([0.9]);
    expect(dropped).toEqual([64]);
  });

  it('reports speech cut off by a flush before it counted', () => {
    const dropped: number[] = [];
    const seg = createVadSegmenter({
      minSpeechMs: 320,
      onPause: () => {},
      onDiscard: (speechMs) => dropped.push(speechMs),
    });
    feed(seg, 3, 0.9);
    expect(seg.flush()).toBeNull();
    expect(dropped).toEqual([96]);
  });
});
