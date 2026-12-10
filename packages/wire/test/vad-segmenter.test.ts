import { describe, expect, it, vi } from 'vitest';
import { createVadSegmenter, type Utterance } from '../src/vad-segmenter.js';
import { DEFAULT_SHARED_SETTINGS, SharedSettings } from '../src/events.js';
import { createSileroStepper, directCallVadSettings, SILERO_WINDOW } from '../src/silero-vad.js';

const W = SILERO_WINDOW;
const win = (v = 1): Int16Array => new Int16Array(W).fill(v);
/** Feed `n` windows with probability `p`; returns any utterance that finished. */
function feed(seg: ReturnType<typeof createVadSegmenter>, n: number, p: number): Utterance[] {
  const out: Utterance[] = [];
  for (let i = 0; i < n; i++) {
    const u = seg.push(win(p > 0.3 ? 7 : 0), p);
    if (u) out.push(u);
  }
  return out;
}
// 32 ms per window.
const ms = (m: number): number => Math.ceil(m / 32);

describe('VAD segmenter', () => {
  it('speech is what the model says: loud audio with a low probability is not speech', () => {
    const seg = createVadSegmenter({ silenceMs: 1000 });
    expect(feed(seg, ms(3000), 0.1)).toEqual([]);
    expect(seg.speaking).toBe(false);
  });

  it('an utterance runs from speech to the long quiet, with the speech length', () => {
    const seg = createVadSegmenter({ silenceMs: 640 });
    feed(seg, 5, 0.01);
    feed(seg, ms(1000), 0.9);
    expect(seg.speaking).toBe(true);
    const done = feed(seg, ms(640), 0.01);
    expect(done).toHaveLength(1);
    expect(done[0]!.speechMs).toBeGreaterThanOrEqual(1000);
    expect(done[0]!.speechMs).toBeLessThan(1100);
    expect(seg.speaking).toBe(false);
  });

  it('the threshold is the setting: 0.6 is speech at 0.5 and not at 0.7', () => {
    const low = createVadSegmenter({ silenceMs: 640, threshold: 0.5 });
    feed(low, ms(500), 0.6);
    expect(low.speaking).toBe(true);
    const high = createVadSegmenter({ silenceMs: 640, threshold: 0.7 });
    feed(high, ms(500), 0.6);
    expect(high.speaking).toBe(false);
  });

  it('speech shorter than the minimum is dropped once it stops, and never counts as speaking', () => {
    const seg = createVadSegmenter({ silenceMs: 10_000, minSpeechMs: 250 });
    feed(seg, 4, 0.9); // 128 ms
    expect(seg.speaking).toBe(false);
    feed(seg, 10, 0.01);
    // The click is gone: what follows starts afresh and is not glued to it.
    feed(seg, ms(300), 0.9);
    expect(seg.speaking).toBe(true);
    const done = feed(seg, ms(10_000), 0.01);
    expect(done).toHaveLength(1);
    expect(done[0]!.speechMs).toBeLessThan(400);
  });

  it('the minimum speech is the setting', () => {
    const seg = createVadSegmenter({ silenceMs: 10_000, minSpeechMs: 100 });
    feed(seg, 4, 0.9);
    expect(seg.speaking).toBe(true);
  });

  it('a dip between the thresholds does not count as quiet; one under it does', () => {
    const seg = createVadSegmenter({ silenceMs: 640 });
    feed(seg, ms(600), 0.9);
    expect(feed(seg, ms(5000), 0.4)).toEqual([]);
    expect(feed(seg, ms(640), 0.1)).toHaveLength(1);
  });

  it('asks at a short quiet whether the speaker has finished, once, and cut ends it', () => {
    const pauses: number[] = [];
    const seg = createVadSegmenter({
      silenceMs: 10_000,
      pauseMs: 640,
      onPause: (_pcm, seq) => pauses.push(seq),
    });
    feed(seg, ms(600), 0.9);
    feed(seg, ms(2000), 0.01);
    expect(pauses).toHaveLength(1);
    const u = seg.cut(pauses[0]!);
    expect(u).not.toBeNull();
    expect(seg.speaking).toBe(false);
  });

  it('a late verdict does not cut speech that resumed', () => {
    const pauses: number[] = [];
    const seg = createVadSegmenter({
      silenceMs: 10_000,
      pauseMs: 640,
      onPause: (_pcm, seq) => pauses.push(seq),
    });
    feed(seg, ms(600), 0.9);
    feed(seg, ms(700), 0.01);
    feed(seg, 3, 0.9);
    expect(seg.cut(pauses[0]!)).toBeNull();
    expect(seg.speaking).toBe(true);
  });

  it('flush ends what was heard; nothing heard is null', () => {
    const seg = createVadSegmenter({ silenceMs: 10_000 });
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
  it('absent settings are Silero’s defaults', () => {
    expect(directCallVadSettings({})).toEqual({ threshold: 0.5, minSpeechMs: 250 });
    expect(
      directCallVadSettings({ directCallVadThreshold: 0.7, directCallMinSpeechMs: 100 }),
    ).toEqual({
      threshold: 0.7,
      minSpeechMs: 100,
    });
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
    expect(SharedSettings.safeParse({ ...set, directCallMinSpeechMs: 0 }).success).toBe(false);
  });
});
