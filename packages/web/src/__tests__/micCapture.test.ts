// micCapture: one device, shared by every subscriber, read as input.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CALL_MIC_PROCESSING,
  CLOSE_GRACE_MS,
  MIC_BUFFER_FRAMES,
  createMicCapture,
  warmMicDevices,
  type MicCaptureDeps,
  type TrackProcessorCtor,
} from '../lib/micCapture.js';

class FakeTrack extends EventTarget {
  stopped = false;
  readable!: ReadableStream<AudioData>;
  stop(): void {
    this.stopped = true;
  }
}

interface Opened {
  constraints: MediaStreamConstraints;
  track: FakeTrack;
  push(samples: number[], rate?: number): void;
}

class FakeProcessor {
  static bufferSizes: (number | undefined)[] = [];
  readable: ReadableStream<AudioData>;
  constructor({ track, maxBufferSize }: { track: FakeTrack; maxBufferSize?: number }) {
    FakeProcessor.bufferSizes.push(maxBufferSize);
    this.readable = track.readable;
  }
}

/** `prime`: the device delivers an empty first frame as soon as it opens, so a subscription resolves; tests of the wait itself turn it off. */
function harness(extra: Partial<MicCaptureDeps> = {}, prime = true) {
  const opened: Opened[] = [];
  const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
    const track = new FakeTrack();
    let controller!: ReadableStreamDefaultController<AudioData>;
    track.readable = new ReadableStream<AudioData>({ start: (c) => (controller = c) });
    opened.push({
      constraints,
      track,
      push: (samples, rate = 16_000) =>
        controller.enqueue({
          numberOfFrames: samples.length,
          sampleRate: rate,
          copyTo: (dest: Float32Array) => dest.set(samples),
          close() {},
        } as unknown as AudioData),
    });
    if (prime) opened.at(-1)!.push([]);
    return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  });
  const mic = createMicCapture({
    getUserMedia,
    TrackProcessor: FakeProcessor as unknown as TrackProcessorCtor,
    ...extra,
  });
  return { mic, opened, getUserMedia };
}

beforeEach(() =>
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  }),
);
afterEach(() => vi.useRealTimers());

describe('micCapture', () => {
  it('opens the device once for any number of subscribers and gives each the same frames', async () => {
    const { mic, opened, getUserMedia } = harness();
    const a: number[] = [];
    const b: number[] = [];
    await mic.subscribe({ onFrame: (f) => a.push(f.pcm.length) });
    await mic.subscribe({ onFrame: (f) => b.push(f.pcm.length) });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    opened[0]!.push([0.1, 0.2, 0.3]);
    await vi.waitFor(() => expect(a).toEqual([3]));
    expect(b).toEqual([3]);
  });

  it('resolves only once the first audio frame has arrived, not when the device opens', async () => {
    const { mic, opened } = harness({}, false);
    let resolved = false;
    const sub = mic.subscribe({ onFrame: () => {} }).then(() => (resolved = true));
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(50);
    expect(resolved).toBe(false);
    opened[0]!.push([0.1, 0.2]);
    await sub;
    expect(resolved).toBe(true);
  });

  it('a mic that stops before any audio arrives rejects the subscription', async () => {
    const { mic, opened } = harness({}, false);
    const sub = mic.subscribe({ onFrame: () => {} });
    const caught = expect(sub).rejects.toThrow('Microphone stopped');
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.track.dispatchEvent(new Event('ended'));
    await caught;
  });

  it('logs where the time went on the first frame of an open', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { mic, opened } = harness();
    await mic.subscribe({ onFrame: () => {} });
    opened[0]!.push([0.1]);
    await vi.waitFor(() => expect(info).toHaveBeenCalledTimes(1));
    expect(info.mock.calls[0]![0]).toMatch(
      /^\[patch-voice\] mic open \".*\" \d+Hz: getUserMedia \d+ms, reader \d+ms, first frame \d+ms$/,
    );
    info.mockRestore();
  });

  it('buffers seconds of frames, so a busy page does not drop audio', async () => {
    FakeProcessor.bufferSizes = [];
    const { mic } = harness();
    await mic.subscribe({ onFrame: () => {} });
    expect(FakeProcessor.bufferSizes).toEqual([MIC_BUFFER_FRAMES]);
    expect(MIC_BUFFER_FRAMES).toBeGreaterThanOrEqual(100);
  });

  it('a call that cannot open the mic leaves a running dictation its mic', async () => {
    const { mic, opened, getUserMedia } = harness();
    const dictation: number[] = [];
    const errors: string[] = [];
    await mic.subscribe({
      onFrame: (f) => dictation.push(f.pcm.length),
      onError: (e) => errors.push(e.message),
    });
    getUserMedia.mockRejectedValueOnce(new Error('OverconstrainedError'));
    await expect(mic.subscribe({ call: true, onFrame: () => {} })).rejects.toThrow(
      'OverconstrainedError',
    );
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    opened[1]!.push([0.1, 0.2]);
    await vi.waitFor(() => expect(dictation).toEqual([2]));
    expect(errors).toEqual([]);
  });

  it('resamples once to 16 kHz and numbers frames by samples published', async () => {
    const { mic, opened } = harness();
    const seen: { n: number; index: number }[] = [];
    await mic.subscribe({ onFrame: (f) => seen.push({ n: f.pcm.length, index: f.index }) });
    opened[0]!.push(new Array(480).fill(0.5), 48_000);
    opened[0]!.push(new Array(480).fill(0.5), 48_000);
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[0]).toEqual({ n: 160, index: 0 });
    expect(seen[1]!.index).toBe(160);
  });

  it('keeps the device through the grace period, then closes it', async () => {
    const { mic, opened, getUserMedia } = harness();
    const off = await mic.subscribe({ onFrame: () => {} });
    off();
    vi.advanceTimersByTime(CLOSE_GRACE_MS - 1);
    expect(opened[0]!.track.stopped).toBe(false);
    const again = await mic.subscribe({ onFrame: () => {} });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    again();
    vi.advanceTimersByTime(CLOSE_GRACE_MS);
    expect(opened[0]!.track.stopped).toBe(true);
  });

  it('uses the chosen constraints by default and call processing while any subscriber needs it', async () => {
    const { mic, opened, getUserMedia } = harness();
    const plain: number[] = [];
    await mic.subscribe({ onFrame: (f) => plain.push(f.pcm.length) });
    expect(opened[0]!.constraints).toEqual({ audio: true });

    const offCall = await mic.subscribe({ call: true, onFrame: () => {} });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(opened[0]!.track.stopped).toBe(true);
    expect(opened[1]!.constraints).toEqual({ audio: { ...CALL_MIC_PROCESSING } });
    // The plain subscriber carries on across the reopen.
    opened[1]!.push([0.1, 0.1]);
    await vi.waitFor(() => expect(plain).toEqual([2]));

    offCall();
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(opened[2]!.constraints).toEqual({ audio: true });
  });

  it('a mic that ends after running a while is reopened, and subscribers carry on', async () => {
    const { mic, opened, getUserMedia } = harness();
    const got: number[] = [];
    await mic.subscribe({ onFrame: (f) => got.push(f.pcm.length), onError: () => got.push(-1) });
    vi.advanceTimersByTime(1_500);
    opened[0]!.track.dispatchEvent(new Event('ended'));
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(opened[0]!.track.stopped).toBe(true);
    opened[1]!.push([0.1, 0.1]);
    await vi.waitFor(() => expect(got).toEqual([2]));
  });

  it('follows the input when the devices change', async () => {
    const devices = new EventTarget();
    const { mic, getUserMedia } = harness({ mediaDevices: devices });
    await mic.subscribe({ onFrame: () => {} });
    vi.advanceTimersByTime(1_500);
    devices.dispatchEvent(new Event('devicechange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('a device change right after opening is followed, not reported as a broken mic', async () => {
    const devices = new EventTarget();
    const { mic, getUserMedia } = harness({ mediaDevices: devices });
    const errors: string[] = [];
    await mic.subscribe({ onFrame: () => {}, onError: (e) => errors.push(e.message) });
    devices.dispatchEvent(new Event('devicechange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toEqual([]);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('reopens a mic that stays open but stops delivering audio', async () => {
    const { mic, opened, getUserMedia } = harness();
    const got: number[] = [];
    await mic.subscribe({ onFrame: (f) => got.push(f.pcm.length), onError: () => got.push(-1) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(opened[0]!.track.stopped).toBe(true);
    opened[1]!.push([0.1, 0.1]);
    await vi.waitFor(() => expect(got).toEqual([2]));
  });

  it('a mic that ends straight after opening is reported, not retried', async () => {
    const { mic, opened, getUserMedia } = harness();
    const errors: string[] = [];
    await mic.subscribe({ onFrame: () => {}, onError: (e) => errors.push(e.message) });
    opened[0]!.track.dispatchEvent(new Event('ended'));
    expect(errors).toEqual(['Microphone stopped']);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(opened[0]!.track.stopped).toBe(true);
  });

  it('says so when a changed mic cannot be reopened', async () => {
    const { mic, opened, getUserMedia } = harness();
    const errors: string[] = [];
    await mic.subscribe({ onFrame: () => {}, onError: (e) => errors.push(e.message) });
    vi.advanceTimersByTime(1_500);
    getUserMedia.mockRejectedValueOnce(new Error('NotFoundError'));
    opened[0]!.track.dispatchEvent(new Event('ended'));
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toEqual(['Microphone changed and could not be reopened: NotFoundError']);
  });

  it('rejects the subscription when permission is denied, and a later subscribe retries', async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('mic denied'))
      .mockRejectedValueOnce(new Error('mic denied again'));
    const mic = createMicCapture({
      getUserMedia,
      TrackProcessor: class {} as unknown as TrackProcessorCtor,
    });
    await expect(mic.subscribe({ onFrame: () => {} })).rejects.toThrow('mic denied');
    await expect(mic.subscribe({ onFrame: () => {} })).rejects.toThrow('mic denied again');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('fails loudly when MediaStreamTrackProcessor is missing', async () => {
    const mic = createMicCapture({ getUserMedia: vi.fn() });
    await expect(mic.subscribe({ onFrame: () => {} })).rejects.toThrow(
      'needs MediaStreamTrackProcessor',
    );
  });

  it('a throwing subscriber does not stop the others', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { mic, opened } = harness();
    const got: number[] = [];
    await mic.subscribe({
      onFrame: () => {
        throw new Error('boom');
      },
    });
    await mic.subscribe({ onFrame: (f) => got.push(f.pcm.length) });
    opened[0]!.push([0.1, 0.1]);
    await vi.waitFor(() => expect(got).toEqual([2]));
    err.mockRestore();
  });
});

describe('warmMicDevices', () => {
  it('enumerates the devices and opens no microphone', async () => {
    const enumerateDevices = vi.fn(async () => []);
    await warmMicDevices({ enumerateDevices });
    expect(enumerateDevices).toHaveBeenCalledOnce();
  });

  it('surfaces a failure rather than hiding it', async () => {
    const enumerateDevices = vi.fn(async () => {
      throw new Error('no audio service');
    });
    await expect(warmMicDevices({ enumerateDevices })).rejects.toThrow('no audio service');
  });
});
