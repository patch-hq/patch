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
  class FakeCtx {
    state = 'running';
    currentTime = 1;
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
  return { Ctx: FakeCtx as unknown as typeof AudioContext, started };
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
    pb.write(new Int16Array(2400));
    const finished = pb.finish();
    pb.stop();
    await finished;
    expect(started[0]!.node.stopped).toBe(true);
    pb.write(new Int16Array(10));
    expect(started).toHaveLength(1);
  });
});
