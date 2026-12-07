import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMicCapture } from '../lib/micCapture.js';
import { createFakeMic, type FakeMic } from './helpers/fakeMic.js';
import {
  ClipBuilder,
  MIN_TAIL_SECONDS,
  SILENCE_RMS,
  bytesToBase64,
  pcm16ToWav,
  rmsOfPcm16,
  startMeetingCapture,
  AUTO_END_SILENCE_SECONDS,
} from '../lib/meetingCapture.js';

const loud = (n: number): Int16Array => new Int16Array(n).fill(8000);

describe('pcm16ToWav', () => {
  it('writes a 16 kHz mono PCM16 header', () => {
    const wav = pcm16ToWav(loud(100));
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.subarray(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.subarray(8, 12))).toBe('WAVE');
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(40, true)).toBe(200);
    expect(wav.length).toBe(244);
  });
});

describe('bytesToBase64', () => {
  it('round-trips large buffers', () => {
    const b = new Uint8Array(100_000).map((_, i) => i % 251);
    expect(Uint8Array.from(atob(bytesToBase64(b)), (c) => c.charCodeAt(0))).toEqual(b);
  });
});

describe('ClipBuilder', () => {
  it('cuts a clip each time the clip length is full', () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder((w) => clips.push(w), 2);
    for (let i = 0; i < 5; i++) b.push(loud(16000)); // 5 s
    expect(clips).toHaveLength(2);
    expect(clips[0]!.length).toBe(44 + 2 * 16000 * 2);
  });

  it('drops a silent clip instead of sending it to Whisper', () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder((w) => clips.push(w), 1);
    b.push(new Int16Array(16000));
    expect(clips).toHaveLength(0);
    expect(rmsOfPcm16(new Int16Array(10))).toBeLessThan(SILENCE_RMS);
  });

  it('setClipSeconds shortens the clip from now on, flushing a buffer already long enough', () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder((w) => clips.push(w), 15);
    b.push(loud(16000 * 4));
    expect(clips).toHaveLength(0);
    b.setClipSeconds(3);
    expect(clips).toHaveLength(1);
    b.push(loud(16000 * 3));
    expect(clips).toHaveLength(2);
  });

  it('flush sends a worthwhile tail and discards a trivial one', () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder((w) => clips.push(w), 15);
    b.push(loud(16000 * MIN_TAIL_SECONDS));
    b.flush();
    expect(clips).toHaveLength(1);
    b.push(loud(1000));
    b.flush();
    expect(clips).toHaveLength(1);
  });
});

describe('startMeetingCapture', () => {
  let mic: FakeMic;
  beforeEach(() => {
    mic = createFakeMic();
    useMicCapture(mic);
  });
  afterEach(() => useMicCapture(null));

  it('rejects when the microphone cannot be opened', async () => {
    mic.denyNext(new Error('mic denied'));
    await expect(startMeetingCapture({ mic: true }, () => {})).rejects.toThrow('mic denied');
  });

  it('cuts mic clips from the shared mic and releases it on stop', async () => {
    const clips: Array<[string, string]> = [];
    const capture = await startMeetingCapture(
      { mic: true },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 1 },
    );
    mic.emit(loud(16000));
    expect(clips.map(([source]) => source)).toEqual(['mic']);
    capture.stop();
    expect(mic.subscribers).toHaveLength(0);
  });

  it('says so, naming the consequence, when the mic is lost, and nothing after stop', async () => {
    const onMicError = vi.fn();
    await startMeetingCapture({ mic: true }, () => {}, { onMicError });
    mic.fail(new Error('Microphone stopped'));
    expect(onMicError).toHaveBeenCalledOnce();
    expect(onMicError.mock.calls[0]![0].message).toBe(
      'Microphone stopped. Your side is no longer being heard',
    );

    const quiet = vi.fn();
    const capture = await startMeetingCapture({ mic: true }, () => {}, { onMicError: quiet });
    capture.stop();
    mic.fail(new Error('late'));
    expect(quiet).not.toHaveBeenCalled();
  });

  it('captures system audio from a PCM feed, with no stream or screen involved', async () => {
    const clips: Array<[string, string]> = [];
    let push: ((pcm: Int16Array) => void) | null = null;
    const unsubscribe = vi.fn();
    const stopFeed = vi.fn();
    const capture = await startMeetingCapture(
      {
        system: {
          subscribe: (cb) => {
            push = cb;
            return unsubscribe;
          },
          stop: stopFeed,
        },
      },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 1 },
    );
    push!(loud(16000));
    expect(clips).toHaveLength(1);
    expect(clips[0]![0]).toBe('system');
    capture.setPaused(true);
    push!(loud(16000));
    expect(clips).toHaveLength(1);
    capture.stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(stopFeed).toHaveBeenCalledOnce();
  });

  it('cleans the call out of the mic when both are captured, so each utterance is heard once', async () => {
    const clips: Array<[string, string]> = [];
    let push: ((pcm: Int16Array) => void) | null = null;
    const capture = await startMeetingCapture(
      {
        mic: true,
        system: {
          subscribe: (cb) => {
            push = cb;
            return () => {};
          },
          stop: () => {},
        },
      },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 4 },
    );
    // Someone on the call talks for 24 s; the laptop speakers put it into the mic 150 ms later.
    let seed = 3;
    const noise = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x80000000 - 1;
    };
    const far = new Int16Array(24 * 16000);
    let lp = 0;
    for (let i = 0; i < far.length; i++) {
      lp += 0.45 * (noise() - lp);
      far[i] = lp * 6000 * Math.max(0, Math.sin((2 * Math.PI * 3.1 * i) / 16000));
    }
    const chunk = 1600;
    for (let at = 0; at < far.length; at += chunk) {
      push!(far.subarray(at, at + chunk));
      const heardByMic = new Int16Array(chunk);
      for (let i = 0; i < chunk; i++) heardByMic[i] = (far[at + i - 2400] ?? 0) * 0.5;
      mic.emit(heardByMic);
    }
    capture.stop();
    const heard = (source: string): number => clips.filter(([s]) => s === source).length;
    expect(heard('system')).toBeGreaterThanOrEqual(5);
    // The mic clips that survive are only the first seconds, before the canceller has locked on.
    expect(heard('mic')).toBeLessThanOrEqual(2);
  });

  it('taps the system lane before the silence gate, so a near-silent tap is still recorded', async () => {
    const raw: Array<[string, number]> = [];
    let push: ((pcm: Int16Array) => void) | null = null;
    await startMeetingCapture(
      { system: { subscribe: (cb) => ((push = cb), () => {}), stop: () => {} } },
      () => {},
      { onRaw: (lane, pcm) => raw.push([lane, pcm.length]) },
    );
    push!(new Int16Array(1600));
    expect(raw).toEqual([['system', 1600]]);
  });

  it('rejects when there is nothing to capture', async () => {
    await expect(startMeetingCapture({}, () => {})).rejects.toThrow(/no audio sources/);
  });
});

describe('auto-end on a long silence', () => {
  const feed = () => {
    let cb: ((p: Int16Array) => void) | null = null;
    return {
      push: (p: Int16Array) => cb!(p),
      src: {
        subscribe: (f: (p: Int16Array) => void) => {
          cb = f;
          return () => {};
        },
        stop: () => {},
      },
    };
  };
  const quiet = (s: number): Int16Array => new Int16Array(16000 * s);

  it('fires once when the far end has said nothing for the whole window', async () => {
    const f = feed();
    const onSilence = vi.fn();
    await startMeetingCapture({ system: f.src }, () => {}, {
      clipSeconds: 10,
      onSilence,
    });
    for (let i = 0; i < AUTO_END_SILENCE_SECONDS / 10 - 1; i++) f.push(quiet(10));
    expect(onSilence).not.toHaveBeenCalled();
    f.push(quiet(10));
    f.push(quiet(10));
    f.push(quiet(10));
    expect(onSilence).toHaveBeenCalledTimes(1);
  });

  it('speech resets the window', async () => {
    const f = feed();
    const onSilence = vi.fn();
    await startMeetingCapture({ system: f.src }, () => {}, {
      clipSeconds: 10,
      onSilence,
    });
    for (let i = 0; i < 25; i++) f.push(quiet(10));
    f.push(loud(16000 * 10));
    for (let i = 0; i < 25; i++) f.push(quiet(10));
    expect(onSilence).not.toHaveBeenCalled();
  });
});
