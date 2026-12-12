// A direct call's reply plays as its chunks arrive (spec/07 § Direct calls).
import { describe, expect, it } from 'vitest';
import { createPcmPlayer } from '../lib/direct/pcmPlayer.js';

function fakeAudio() {
  const started: Array<{ at: number; length: number; node: FakeNode }> = [];
  class FakeNode {
    buffer: { length: number; duration: number } | null = null;
    onended: (() => void) | null = null;
    stopped = false;
    connect() {}
    start(at: number) {
      started.push({ at, length: this.buffer!.length, node: this });
    }
    stop() {
      this.stopped = true;
    }
  }
  const clock = { now: 1 };
  const made: unknown[] = [];
  class FakeCtx {
    state = 'running';
    constructor(opts?: unknown) {
      made.push(opts);
    }
    get currentTime() {
      return clock.now;
    }
    destination = {};
    resume = async () => {};
    close = async () => {};
    createBuffer(_ch: number, length: number, rate: number) {
      return { length, duration: length / rate, getChannelData: () => new Float32Array(length) };
    }
    createBufferSource() {
      return new FakeNode();
    }
  }
  return { Ctx: FakeCtx as unknown as typeof AudioContext, started, clock, made };
}

describe('the call’s streaming player', () => {
  it('queues each chunk right after the one before and finishes when the last has played', async () => {
    const { Ctx, started } = fakeAudio();
    const pb = createPcmPlayer(Ctx).open(24000);
    pb.write(new Int16Array(2400));
    pb.write(new Int16Array(4800));
    expect(started.map((s) => [s.at, s.length])).toEqual([
      [1, 2400],
      [1.1, 4800],
    ]);
    let done = false;
    const finished = pb.finish().then(() => (done = true));
    await Promise.resolve();
    started[0]!.node.onended?.();
    await Promise.resolve();
    expect(done).toBe(false);
    started[1]!.node.onended?.();
    await finished;
    expect(done).toBe(true);
  });

  it('stopping silences what is queued and releases finish', async () => {
    const { Ctx, started } = fakeAudio();
    const pb = createPcmPlayer(Ctx).open(24000);
    pb.write(new Int16Array(7200));
    const finished = pb.finish();
    pb.stop();
    await finished;
    expect(started[0]!.node.stopped).toBe(true);
    pb.write(new Int16Array(10));
    expect(started).toHaveLength(1);
  });

  it('a steady line plays each piece from its first chunk: the buffer starts at none', () => {
    const { Ctx, started, clock } = fakeAudio();
    const pb = createPcmPlayer(Ctx).open(24000);
    pb.write(new Int16Array(240));
    expect(started).toHaveLength(1);
    // The next chunk arrives before the first has finished: on time, nothing grows.
    clock.now = 1.005;
    pb.write(new Int16Array(2400));
    expect(started.map((s) => [+s.at.toFixed(4), s.length])).toEqual([
      [1, 240],
      [1.01, 2400],
    ]);
  });

  it('a late chunk grows the buffer by its lateness, and later pieces start with that much queued', () => {
    const { Ctx, started, clock } = fakeAudio();
    const gaps: number[] = [];
    const buffers: number[] = [];
    const player = createPcmPlayer(Ctx, {
      onDry: (ms) => gaps.push(ms),
      onBuffer: (ms) => buffers.push(ms),
    });
    const first = player.open(24000);
    first.write(new Int16Array(7200)); // 0.3 s from 1 s
    clock.now = 1.5; // the next is 0.2 s late
    first.write(new Int16Array(2400));
    expect(buffers).toEqual([200]);
    expect(gaps).toEqual([200]);
    // Ran dry: it waits for the 0.2 s it now knows it needs.
    expect(started).toHaveLength(1);
    first.write(new Int16Array(2400));
    expect(started).toHaveLength(3);

    const second = player.open(24000);
    clock.now = 3;
    second.write(new Int16Array(2400));
    expect(started).toHaveLength(3);
    second.write(new Int16Array(2400));
    expect(started.slice(3).map((s) => [+s.at.toFixed(4), s.length])).toEqual([
      [3, 2400],
      [3.1, 2400],
    ]);
  });

  it('a piece shorter than the buffer plays once all of it is in', async () => {
    const { Ctx, started, clock } = fakeAudio();
    const player = createPcmPlayer(Ctx);
    const first = player.open(24000);
    first.write(new Int16Array(2400));
    clock.now = 2; // 0.9 s late: the buffer is now 0.9 s
    first.write(new Int16Array(2400));
    const short = player.open(24000);
    short.write(new Int16Array(1200));
    const before = started.length;
    const finished = short.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toHaveLength(before + 1);
    started.at(-1)!.node.onended?.();
    await finished;
  });

  it('runs its context at the speech rate, so chunks join sample for sample', () => {
    const { Ctx, made } = fakeAudio();
    createPcmPlayer(Ctx);
    expect(made).toEqual([{ sampleRate: 24000 }]);
  });
});
