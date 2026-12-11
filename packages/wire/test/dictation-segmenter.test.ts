import { describe, expect, it } from 'vitest';
import {
  createDictationSegmenter,
  type DictationSegmenterOptions,
} from '../src/dictation-segmenter.js';
import { SILERO_WINDOW } from '../src/silero-vad.js';
import type { DirectVad } from '../src/direct-call-runtime.js';

const W = SILERO_WINDOW;
// 32 ms per window.
const ms = (m: number): number => Math.ceil(m / 32);

/** A fake Silero: a window's first sample is the probability, in tenths. Loudness means nothing to it. */
function fakeVad(): DirectVad & { resets: number; seen: number } {
  const v = {
    label: 'Silero VAD',
    resets: 0,
    seen: 0,
    async probability(window: Int16Array): Promise<number> {
      v.seen++;
      return (window[0] ?? 0) / 10;
    },
    reset(): void {
      v.resets++;
    },
  };
  return v;
}
/** `n` windows of probability `p` (loud only when it is speech, though the model never looks). */
const windows = (n: number, p: number): Int16Array => {
  const out = new Int16Array(n * W);
  for (let i = 0; i < n; i++) out.fill(Math.round(p * 10), i * W, (i + 1) * W);
  return out;
};

function make(opts: Partial<DictationSegmenterOptions> = {}) {
  const log = {
    utterances: [] as Int16Array[],
    pauses: [] as number[],
    starts: [] as number[],
    audio: 0,
    ends: 0,
    errors: [] as string[],
  };
  const vad = fakeVad();
  const seg = createDictationSegmenter({
    vad,
    silenceMs: 1000,
    onUtterance: (pcm) => log.utterances.push(pcm),
    onPause: (_pcm, seq) => log.pauses.push(seq),
    onSpeechStart: (pcm) => log.starts.push(pcm.length),
    onSpeechAudio: () => log.audio++,
    onSpeechEnd: () => log.ends++,
    onError: (e) => log.errors.push(e.message),
    ...opts,
  });
  return { seg, log, vad };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('dictation segmenter', () => {
  it('resets the VAD stream when it starts', () => {
    const { vad } = make();
    expect(vad.resets).toBe(1);
  });

  it('loud audio the model does not call speech is never an utterance', async () => {
    // Every sample is at full scale; the fake model reads only the first sample as a low probability.
    const { seg, log } = make();
    const loud = new Int16Array(W * 100).fill(20000);
    for (let i = 0; i < 100; i++) loud[i * W] = 2; // probability 0.2
    seg.push(loud);
    await settle();
    expect(log.utterances).toEqual([]);
    expect(log.starts).toEqual([]);
    expect(seg.speaking).toBe(false);
  });

  it('speech then silenceMs of quiet delivers one utterance', async () => {
    const { seg, log } = make({ silenceMs: 1000 });
    seg.push(windows(ms(600), 0.9));
    await settle();
    expect(seg.speaking).toBe(true);
    seg.push(windows(ms(1000) + 2, 0.1));
    await settle();
    expect(log.utterances).toHaveLength(1);
    expect(seg.speaking).toBe(false);
    expect(log.ends).toBe(1);
  });

  it('speech shorter than the minimum is dropped, not delivered', async () => {
    const { seg, log } = make({ minSpeechMs: 400 });
    seg.push(windows(ms(200), 0.9));
    seg.push(windows(ms(2000), 0.1));
    await settle();
    expect(log.utterances).toEqual([]);
    expect(log.starts).toEqual([]);
  });

  it('uses the threshold it is given', async () => {
    const strict = make({ threshold: 0.95 });
    strict.seg.push(windows(ms(600), 0.9));
    await settle();
    expect(strict.seg.speaking).toBe(false);
    const lax = make({ threshold: 0.5 });
    lax.seg.push(windows(ms(600), 0.9));
    await settle();
    expect(lax.seg.speaking).toBe(true);
  });

  it('hands the preview the utterance so far, then each window after', async () => {
    const { seg, log } = make({ minSpeechMs: 100 });
    seg.push(windows(10, 0.9));
    await settle();
    expect(log.starts).toHaveLength(1);
    expect(log.starts[0]).toBeGreaterThan(0);
    expect(log.starts[0]! + log.audio * W).toBe(10 * W);
  });

  it('asks whether the speaker has finished at pauseMs, once per quiet stretch, and cut ends it', async () => {
    const { seg, log } = make({ pauseMs: 700, silenceMs: 10_000 });
    seg.push(windows(ms(600), 0.9));
    seg.push(windows(ms(400), 0.1));
    await settle();
    expect(log.pauses).toEqual([]); // not yet 700 ms
    seg.push(windows(ms(400), 0.1));
    await settle();
    expect(log.pauses).toHaveLength(1);
    const cut = seg.cut(log.pauses[0]!);
    expect(cut).not.toBeNull();
    expect(seg.speaking).toBe(false);
    expect(log.ends).toBe(1);
  });

  it('a late verdict does not cut speech that resumed', async () => {
    const { seg, log } = make({ pauseMs: 700, silenceMs: 10_000 });
    seg.push(windows(ms(600), 0.9));
    seg.push(windows(ms(800), 0.1));
    await settle();
    const seq = log.pauses[0]!;
    seg.push(windows(ms(300), 0.9));
    await settle();
    expect(seg.cut(seq)).toBeNull();
    expect(seg.speaking).toBe(true);
  });

  it('without pauseMs only silenceMs ends an utterance', async () => {
    const { seg, log } = make({ silenceMs: 3000 });
    seg.push(windows(ms(600), 0.9));
    seg.push(windows(ms(2000), 0.1));
    await settle();
    expect(log.pauses).toEqual([]);
    expect(log.utterances).toEqual([]);
  });

  it('buffers of any size are cut into the model windows', async () => {
    const { seg, log, vad } = make({ minSpeechMs: 100 });
    const all = windows(20, 0.9);
    for (let at = 0; at < all.length; at += 300) seg.push(all.slice(at, at + 300));
    await settle();
    expect(vad.seen).toBe(Math.floor(all.length / W));
    expect(log.starts).toHaveLength(1);
  });

  it('flush judges what is waiting, then returns the utterance', async () => {
    const { seg } = make();
    seg.push(windows(ms(600), 0.9));
    const rest = await seg.flush();
    expect(rest).not.toBeNull();
    expect(rest!.length).toBeGreaterThan(0);
    expect(seg.speaking).toBe(false);
  });

  it('flush of silence is null', async () => {
    const { seg } = make();
    seg.push(windows(20, 0.1));
    expect(await seg.flush()).toBeNull();
  });

  it('a VAD that fails is reported once, naming it, and nothing else decides', async () => {
    const vad: DirectVad = {
      label: 'Silero VAD',
      probability: async () => {
        throw new Error('the model would not load');
      },
      reset: () => undefined,
    };
    const { seg, log } = make({ vad });
    seg.push(new Int16Array(W * 30).fill(30000));
    await settle();
    expect(log.errors).toEqual(['Silero VAD failed — the model would not load']);
    expect(log.utterances).toEqual([]);
    expect(await seg.flush()).toBeNull();
  });
});
