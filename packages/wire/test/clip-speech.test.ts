import { describe, expect, it, vi } from 'vitest';
import { createClipSpeech } from '../src/clip-speech.js';
import { SILERO_WINDOW } from '../src/silero-vad.js';
import type { DirectVad } from '../src/direct-call-runtime.js';

/** A window's first sample is the probability in tenths when 1..10; louder is noise the model rejects. */
const vad = (): DirectVad => ({
  label: 'Silero VAD',
  probability: async (w) => ((w[0] ?? 0) >= 1 && (w[0] ?? 0) <= 10 ? (w[0] ?? 0) / 10 : 0.02),
  reset: () => undefined,
});
const win = (n: number, v: number): Int16Array => new Int16Array(n * SILERO_WINDOW).fill(v);

describe('clip speech', () => {
  it('is true for speech, false for silence and for loud noise', async () => {
    const c = createClipSpeech({ vad: vad(), onError: () => undefined });
    c.push(win(20, 9));
    expect(await c.take()).toBe(true);
    c.push(win(20, 0));
    expect(await c.take()).toBe(false);
    c.push(win(20, 20000));
    expect(await c.take()).toBe(false);
  });

  it('a stretch is judged on its own audio, not on speech before it', async () => {
    const c = createClipSpeech({ vad: vad(), onError: () => undefined });
    c.push(win(20, 9));
    c.push(win(20, 0));
    const first = c.take();
    c.push(win(20, 0));
    const second = c.take();
    expect([await first, await second]).toEqual([true, false]);
  });

  it('counts speech that runs to the end of the stretch, and audio shorter than a window', async () => {
    const c = createClipSpeech({ vad: vad(), onError: () => undefined });
    c.push(win(2, 0));
    c.push(win(12, 9));
    expect(await c.take()).toBe(true);
    c.push(new Int16Array(100).fill(9));
    expect(await c.take()).toBe(false); // a 100-sample blip is not real speech
  });

  it('honours the threshold and the minimum speech', async () => {
    const weak = createClipSpeech({ vad: vad(), threshold: 0.9, onError: () => undefined });
    weak.push(win(20, 8));
    expect(await weak.take()).toBe(false);
    const long = createClipSpeech({ vad: vad(), minSpeechMs: 600, onError: () => undefined });
    long.push(win(10, 9)); // 320 ms
    expect(await long.take()).toBe(false);
    long.push(win(25, 9)); // 800 ms
    expect(await long.take()).toBe(true);
  });

  it('a failing VAD is reported once, naming it, and every take rejects', async () => {
    const onError = vi.fn();
    const c = createClipSpeech({
      vad: {
        label: 'Silero VAD',
        probability: async () => {
          throw new Error('boom');
        },
        reset: () => undefined,
      },
      onError,
    });
    c.push(win(5, 9));
    await expect(c.take()).rejects.toThrow('Silero VAD failed — boom');
    c.push(win(5, 9));
    await expect(c.take()).rejects.toThrow('Silero VAD failed — boom');
    expect(onError).toHaveBeenCalledOnce();
  });

  it('close releases the stream after what is waiting is judged', async () => {
    const close = vi.fn();
    const c = createClipSpeech({ vad: { ...vad(), close }, onError: () => undefined });
    c.push(win(5, 9));
    c.close();
    await c.take().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(close).toHaveBeenCalledOnce();
  });
});
