import { describe, expect, it } from 'vitest';
import {
  createSileroStreams,
  SILERO_CONTEXT,
  SILERO_STATE_SIZE,
  SILERO_WINDOW,
  type SileroRun,
} from '../src/silero-vad.js';

/** A stand-in model with real state: the probability is the window's marker, the state counts windows seen. */
function model(): {
  run: SileroRun;
  seen: Array<{ marker: number; count: number }>;
  active: () => number;
} {
  const seen: Array<{ marker: number; count: number }> = [];
  let active = 0;
  let max = 0;
  return {
    seen,
    active: () => max,
    run: async (input, state) => {
      active++;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      const marker = Math.round((input[SILERO_CONTEXT] ?? 0) * 32768);
      seen.push({ marker, count: state[0] ?? 0 });
      const next = new Float32Array(SILERO_STATE_SIZE);
      next[0] = (state[0] ?? 0) + 1;
      return { probability: marker / 10, state: next };
    },
  };
}
const win = (marker: number): Int16Array => new Int16Array(SILERO_WINDOW).fill(marker);

describe('Silero streams', () => {
  it('keeps each stream’s state apart when they run together', async () => {
    const m = model();
    const s = createSileroStreams(m.run);
    // Stream 1 sends markers 1.., stream 2 sends 5..; each stream in order, the two at once.
    const feed = async (stream: number, first: number): Promise<void> => {
      for (let i = 0; i < 4; i++) await s.probability(stream, win(first + i));
    };
    await Promise.all([feed(1, 1), feed(2, 5)]);
    for (const stream of [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ]) {
      const mine = m.seen.filter((x) => stream.includes(x.marker));
      expect(mine.map((x) => x.count)).toEqual([0, 1, 2, 3]);
    }
  });

  it('resetting one stream leaves the others alone', async () => {
    const m = model();
    const s = createSileroStreams(m.run);
    await s.probability(1, win(1));
    await s.probability(1, win(1));
    await s.probability(2, win(2));
    s.reset(2);
    await s.probability(2, win(2));
    await s.probability(1, win(1));
    expect(m.seen.filter((x) => x.marker === 1).map((x) => x.count)).toEqual([0, 1, 2]);
    expect(m.seen.filter((x) => x.marker === 2).map((x) => x.count)).toEqual([0, 0]);
  });

  it('runs the model one window at a time', async () => {
    const m = model();
    const s = createSileroStreams(m.run);
    await Promise.all(
      [1, 2, 3].map(async (st) => {
        await s.probability(st, win(1));
        await s.probability(st, win(1));
      }),
    );
    expect(m.active()).toBe(1);
  });

  it('a closed stream starts fresh if it is used again', async () => {
    const m = model();
    const s = createSileroStreams(m.run);
    await s.probability(1, win(1));
    await s.probability(1, win(1));
    s.close(1);
    await s.probability(1, win(1));
    expect(m.seen.map((x) => x.count)).toEqual([0, 1, 0]);
  });

  it('one stream’s failed run does not stop the others', async () => {
    let n = 0;
    const s = createSileroStreams(async (input, state) => {
      if (n++ === 0) throw new Error('boom');
      return { probability: 0.5, state };
    });
    await expect(s.probability(1, win(1))).rejects.toThrow('boom');
    await expect(s.probability(2, win(1))).resolves.toBe(0.5);
  });
});
