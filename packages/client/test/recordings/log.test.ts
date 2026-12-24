import { describe, expect, it, vi } from 'vitest';
import {
  BLOCK_SAMPLES,
  bytesToSamples,
  samplesToBytes,
  startRecordingLog,
} from '../../src/recordings/log.js';
import { memoryRecordingStore } from '../../src/testing/recordingStore.js';

const meta = (id: string, accountId = 'a1') => ({
  id,
  accountId,
  startedAt: 1,
  target: { key: 'c1' },
  sendAfter: false,
  landed: false,
});
const frame = (n: number, v: number) => new Int16Array(n).fill(v);

describe('a recording written to the device as it is made', () => {
  it('survives the app being killed: everything but the unwritten last second is there for the next launch', async () => {
    const store = memoryRecordingStore();
    const log = startRecordingLog(store, meta('r1'), vi.fn());
    for (let i = 0; i < 40; i++) log.write(frame(640, i + 1)); // 1.6 s
    // killed here: no end() is ever called
    await new Promise((r) => setTimeout(r, 0));
    const found = await store.list('a1');
    expect(found.map((m) => m.id)).toEqual(['r1']);
    const heard = await store.read('r1');
    expect(heard.length).toBe(BLOCK_SAMPLES);
    expect(heard[0]).toBe(1);
    expect(heard[heard.length - 1]).toBe(25);
  });

  it('ending the recording writes the rest, in order', async () => {
    const store = memoryRecordingStore();
    const log = startRecordingLog(store, meta('r1'), vi.fn());
    for (let i = 0; i < 40; i++) log.write(frame(640, i + 1));
    await log.end();
    const all = await store.read('r1');
    expect(all.length).toBe(40 * 640);
    expect(all[40 * 640 - 1]).toBe(40);
  });

  it('a change to its facts made at once is not overtaken by its creation', async () => {
    const store = memoryRecordingStore();
    const log = startRecordingLog(store, meta('r1'), vi.fn());
    log.patch({ sendAfter: true });
    await log.end();
    expect((await store.list('a1'))[0]!.sendAfter).toBe(true);
  });

  it('one account never sees another account’s recordings', async () => {
    const store = memoryRecordingStore();
    await startRecordingLog(store, meta('mine', 'a1'), vi.fn()).end();
    await startRecordingLog(store, meta('theirs', 'a2'), vi.fn()).end();
    expect((await store.list('a1')).map((m) => m.id)).toEqual(['mine']);
  });

  it('a write that fails is said once, with the cause, and the audio already written stays', async () => {
    const store = memoryRecordingStore();
    const onFail = vi.fn();
    const log = startRecordingLog(store, meta('r1'), onFail);
    log.write(frame(BLOCK_SAMPLES, 1));
    await log.end();
    store.breakWrites(new Error('no space left on device'));
    log.write(frame(BLOCK_SAMPLES, 2));
    log.write(frame(BLOCK_SAMPLES, 3));
    await log.end();
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail.mock.calls[0]![0].message).toBe('no space left on device');
    expect((await store.read('r1')).length).toBe(BLOCK_SAMPLES);
  });

  it('a recording that cannot be created is said at once, and nothing more is written', async () => {
    const store = memoryRecordingStore();
    store.create = async () => {
      throw new Error('no space left on device');
    };
    const onFail = vi.fn();
    const log = startRecordingLog(store, meta('r1'), onFail);
    log.write(frame(BLOCK_SAMPLES, 1));
    await log.end();
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(onFail.mock.calls[0]![0].message).toBe('no space left on device');
  });
});

describe('a clip kept as samples', () => {
  it('comes back byte for byte, whether its length is odd or even', () => {
    for (const bytes of [Uint8Array.of(1, 2, 3, 4), Uint8Array.of(9, 8, 7), new Uint8Array(0)]) {
      const samples = bytesToSamples(bytes);
      expect(samples.length).toBe(Math.ceil(bytes.length / 2));
      expect([...samplesToBytes(samples, bytes.length)]).toEqual([...bytes]);
    }
  });
});
