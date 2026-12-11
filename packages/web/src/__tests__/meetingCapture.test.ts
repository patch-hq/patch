import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClipSpeech, type ClipSpeech } from '@patch/wire/clip-speech';
import type { DirectVad } from '@patch/wire/direct-call-runtime';
import { useMicCapture } from '../lib/micCapture.js';
import { createFakeMic, type FakeMic } from './helpers/fakeMic.js';
import {
  ClipBuilder,
  MIN_TAIL_SECONDS,
  bytesToBase64,
  pcm16ToWav,
  startMeetingCapture,
  AUTO_END_SILENCE_SECONDS,
} from '../lib/meetingCapture.js';

// A fake Silero VAD. A window is judged by its first sample, never by how loud
// it is: 1..10 is that many tenths of speech probability, anything louder is
// noise the model rejects, and 0 is silence.
const fakeVad = (): DirectVad & { closed: boolean; resets: number } => {
  const v = {
    label: 'Silero VAD',
    closed: false,
    resets: 0,
    probability: async (w: Int16Array): Promise<number> => {
      const m = w[0] ?? 0;
      return m >= 1 && m <= 10 ? m / 10 : 0.02;
    },
    reset: (): void => void v.resets++,
    close: (): void => void (v.closed = true),
  };
  return v;
};
/** One VAD stream per call, as the page's shared worker hands out. */
const vads = (): { open: () => Promise<DirectVad>; made: ReturnType<typeof fakeVad>[] } => {
  const made: ReturnType<typeof fakeVad>[] = [];
  return {
    made,
    open: async () => {
      const v = fakeVad();
      made.push(v);
      return v;
    },
  };
};
/** Speech (p 0.9), loud noise (p 0.02) and silence of `n` samples. */
const speech = (n: number): Int16Array => new Int16Array(n).fill(9);
const noise = (n: number): Int16Array => new Int16Array(n).fill(8000);
const silence = (n: number): Int16Array => new Int16Array(n);
const loud = noise;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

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

const speechFor = (vad: DirectVad = fakeVad()): ClipSpeech =>
  createClipSpeech({ vad, onError: (e) => void errors.push(e) });
let errors: Error[] = [];
beforeEach(() => {
  errors = [];
});

describe('ClipBuilder', () => {
  it('cuts a clip each time the clip length is full, when Silero heard speech in it', async () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder(speechFor(), (w) => clips.push(w), 2);
    for (let i = 0; i < 5; i++) b.push(speech(16000)); // 5 s
    await b.flush();
    expect(clips).toHaveLength(3); // 2 s, 2 s and the 1 s tail
    expect(clips[0]!.length).toBe(44 + 2 * 16000 * 2);
  });

  it('drops a silent clip and a loud clip with no speech in it, reporting both as quiet', async () => {
    const clips: Uint8Array[] = [];
    const quiet: number[] = [];
    const b = new ClipBuilder(
      speechFor(),
      (w) => clips.push(w),
      1,
      (s) => quiet.push(s),
    );
    b.push(silence(16000));
    b.push(noise(16000)); // loud, but the model says it is not speech
    await b.flush();
    expect(clips).toHaveLength(0);
    expect(quiet).toEqual([1, 1]);
  });

  it('drops a blip shorter than the minimum speech', async () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder(speechFor(), (w) => clips.push(w), 1);
    const clip = silence(16000);
    clip.set(speech(512 * 2), 4096); // 64 ms
    b.push(clip);
    await b.flush();
    expect(clips).toHaveLength(0);
  });

  it('judges each clip on its own audio', async () => {
    const heard: boolean[] = [];
    const b = new ClipBuilder(
      speechFor(),
      () => heard.push(true),
      1,
      () => heard.push(false),
    );
    b.push(speech(16000));
    b.push(silence(16000));
    b.push(speech(16000));
    await b.flush();
    expect(heard).toEqual([true, false, true]);
  });

  it('setClipSeconds shortens the clip from now on, flushing a buffer already long enough', async () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder(speechFor(), (w) => clips.push(w), 15);
    b.push(speech(16000 * 4));
    await settle();
    expect(clips).toHaveLength(0);
    b.setClipSeconds(3);
    await b.flush();
    expect(clips).toHaveLength(1);
    b.push(speech(16000 * 3));
    await b.flush();
    expect(clips).toHaveLength(2);
  });

  it('flush sends a worthwhile tail and discards a trivial one', async () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder(speechFor(), (w) => clips.push(w), 15);
    b.push(speech(16000 * MIN_TAIL_SECONDS));
    await b.flush();
    expect(clips).toHaveLength(1);
    b.push(speech(1000));
    await b.flush();
    expect(clips).toHaveLength(1);
  });

  it('a discarded tail does not leak its speech into the next clip', async () => {
    const clips: Uint8Array[] = [];
    const b = new ClipBuilder(speechFor(), (w) => clips.push(w), 15);
    b.push(speech(8000)); // trivial tail, thrown away
    await b.flush();
    b.push(silence(16000));
    await b.flush();
    expect(clips).toHaveLength(0);
  });

  it('a Silero VAD that fails is reported once, naming it, and the clip is not sent', async () => {
    const bad: DirectVad = {
      label: 'Silero VAD',
      probability: async () => {
        throw new Error('session crashed');
      },
      reset: () => undefined,
    };
    const clips: Uint8Array[] = [];
    const quiet = vi.fn();
    const b = new ClipBuilder(speechFor(bad), (w) => clips.push(w), 1, quiet);
    b.push(speech(16000));
    b.push(speech(16000));
    await b.flush();
    expect(clips).toHaveLength(0);
    expect(quiet).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toBe('Silero VAD failed — session crashed');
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
    await expect(
      startMeetingCapture({ mic: true }, () => {}, { vad: vads().open }),
    ).rejects.toThrow('mic denied');
  });

  it('names Silero VAD when it will not load, and opens no device', async () => {
    const f = { subscribe: vi.fn(() => () => {}), stop: vi.fn() };
    await expect(
      startMeetingCapture({ mic: true, system: f }, () => {}, {
        vad: async () => {
          throw new Error('the server has no model');
        },
      }),
    ).rejects.toThrow('Silero VAD would not load — the server has no model');
    expect(mic.subscribers).toHaveLength(0);
    expect(f.subscribe).not.toHaveBeenCalled();
  });

  it('sends a clip with speech and releases the mic on stop', async () => {
    const clips: Array<[string, string]> = [];
    const capture = await startMeetingCapture(
      { mic: true },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 1, vad: vads().open },
    );
    mic.emit(speech(16000));
    await settle();
    expect(clips.map(([source]) => source)).toEqual(['mic']);
    await capture.stop();
    expect(mic.subscribers).toHaveLength(0);
  });

  it('does not send a silent clip or a loud clip with no speech', async () => {
    const clips: Array<[string, string]> = [];
    const capture = await startMeetingCapture(
      { mic: true },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 1, vad: vads().open },
    );
    mic.emit(silence(16000));
    mic.emit(noise(16000));
    await capture.stop();
    expect(clips).toEqual([]);
  });

  it('uses the Speech detection settings: a higher threshold rejects what the default accepts', async () => {
    const clips: Array<[string, string]> = [];
    const weak = (): Int16Array => new Int16Array(16000).fill(8); // p 0.8
    const run = async (threshold: number): Promise<number> => {
      clips.length = 0;
      const capture = await startMeetingCapture({ mic: true }, (s, w) => clips.push([s, w]), {
        clipSeconds: 1,
        vad: vads().open,
        speech: { threshold },
      });
      mic.emit(weak());
      await capture.stop();
      return clips.length;
    };
    expect(await run(0.7)).toBe(1);
    expect(await run(0.9)).toBe(0);
  });

  it('stop delivers the last partial clip before it resolves', async () => {
    const clips: Array<[string, string]> = [];
    const capture = await startMeetingCapture(
      { mic: true },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 6, vad: vads().open },
    );
    mic.emit(speech(16000 * 2));
    expect(clips).toHaveLength(0);
    await capture.stop();
    expect(clips).toHaveLength(1);
  });

  it('closes every Silero stream it opened on stop', async () => {
    const v = vads();
    const capture = await startMeetingCapture(
      { mic: true, system: { subscribe: () => () => {}, stop: () => {} } },
      () => {},
      { vad: v.open },
    );
    await capture.stop();
    expect(v.made.map((m) => m.closed)).toEqual([true, true]);
  });

  it('reports a Silero VAD that fails while listening, and sends nothing', async () => {
    const onVadError = vi.fn();
    const clips: string[] = [];
    const capture = await startMeetingCapture({ mic: true }, (_s, w) => clips.push(w), {
      clipSeconds: 1,
      onVadError,
      vad: async () => ({
        label: 'Silero VAD',
        probability: async () => {
          throw new Error('boom');
        },
        reset: () => undefined,
      }),
    });
    mic.emit(speech(16000));
    await capture.stop();
    expect(clips).toEqual([]);
    expect(onVadError).toHaveBeenCalledOnce();
    expect(onVadError.mock.calls[0]![0].message).toBe('Silero VAD failed — boom');
  });

  it('says so, naming the consequence, when the mic is lost, and nothing after stop', async () => {
    const onMicError = vi.fn();
    await startMeetingCapture({ mic: true }, () => {}, { onMicError, vad: vads().open });
    mic.fail(new Error('Microphone stopped'));
    expect(onMicError).toHaveBeenCalledOnce();
    expect(onMicError.mock.calls[0]![0].message).toBe(
      'Microphone stopped. Your side is no longer being heard',
    );

    const quiet = vi.fn();
    const capture = await startMeetingCapture({ mic: true }, () => {}, {
      onMicError: quiet,
      vad: vads().open,
    });
    await capture.stop();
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
      { clipSeconds: 1, vad: vads().open },
    );
    push!(speech(16000));
    await settle();
    expect(clips).toHaveLength(1);
    expect(clips[0]![0]).toBe('system');
    capture.setPaused(true);
    push!(speech(16000));
    await settle();
    expect(clips).toHaveLength(1);
    await capture.stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(stopFeed).toHaveBeenCalledOnce();
  });

  it('runs Silero on both the mic and the system audio, each on its own stream', async () => {
    const clips: Array<[string, string]> = [];
    let push: ((pcm: Int16Array) => void) | null = null;
    const v = vads();
    const capture = await startMeetingCapture(
      {
        mic: true,
        system: { subscribe: (cb) => ((push = cb), () => {}), stop: () => {} },
      },
      (source, wav) => clips.push([source, wav]),
      { clipSeconds: 1, vad: v.open },
    );
    expect(v.made).toHaveLength(2);
    // Only the far end speaks: only the system clip goes up.
    push!(speech(16000));
    mic.emit(silence(16000));
    await settle();
    expect(clips.map(([s]) => s)).toEqual(['system']);
    // Now the near end speaks.
    mic.emit(speech(16000));
    await capture.stop();
    expect(clips.map(([s]) => s)).toEqual(['system', 'mic']);
  });

  it('judges the mic after the call has been cleaned out of it, so each utterance is heard once', async () => {
    // A stand-in for the model that hears any audible signal as speech (this test is
    // about the echo canceller; the real model is not run in unit tests).
    const audible: DirectVad = {
      label: 'Silero VAD',
      probability: async (w) => {
        let sum = 0;
        for (const x of w) sum += (x / 32768) ** 2;
        return Math.sqrt(sum / w.length) > 0.004 ? 0.95 : 0.02;
      },
      reset: () => undefined,
    };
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
      { clipSeconds: 4, vad: async () => audible },
    );
    // Someone on the call talks for 24 s; the laptop speakers put it into the mic 150 ms later.
    let seed = 3;
    const randomNoise = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x80000000 - 1;
    };
    const far = new Int16Array(24 * 16000);
    let lp = 0;
    for (let i = 0; i < far.length; i++) {
      lp += 0.45 * (randomNoise() - lp);
      far[i] = lp * 6000 * Math.max(0, Math.sin((2 * Math.PI * 3.1 * i) / 16000));
    }
    const chunk = 1600;
    for (let at = 0; at < far.length; at += chunk) {
      push!(far.subarray(at, at + chunk));
      const heardByMic = new Int16Array(chunk);
      for (let i = 0; i < chunk; i++) heardByMic[i] = (far[at + i - 2400] ?? 0) * 0.5;
      mic.emit(heardByMic);
    }
    await capture.stop();
    const heard = (source: string): number => clips.filter(([s]) => s === source).length;
    expect(heard('system')).toBeGreaterThanOrEqual(5);
    // The mic clips that survive are only the first seconds, before the canceller has locked on.
    expect(heard('mic')).toBeLessThanOrEqual(2);
  });

  it('taps the system lane before the speech check, so a silent tap is still recorded', async () => {
    const raw: Array<[string, number]> = [];
    let push: ((pcm: Int16Array) => void) | null = null;
    await startMeetingCapture(
      { system: { subscribe: (cb) => ((push = cb), () => {}), stop: () => {} } },
      () => {},
      { onRaw: (lane, pcm) => raw.push([lane, pcm.length]), vad: vads().open },
    );
    push!(new Int16Array(1600));
    expect(raw).toEqual([['system', 1600]]);
  });

  it('rejects when there is nothing to capture', async () => {
    await expect(startMeetingCapture({}, () => {}, { vad: vads().open })).rejects.toThrow(
      /no audio sources/,
    );
  });
});

describe('auto-end after 5 minutes with no speech', () => {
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
  const quiet = (s: number): Int16Array => silence(16000 * s);

  it('is 5 minutes', () => {
    expect(AUTO_END_SILENCE_SECONDS).toBe(300);
  });

  it('fires once when the far end has had no speech for the whole window', async () => {
    const f = feed();
    const onSilence = vi.fn();
    await startMeetingCapture({ system: f.src }, () => {}, {
      clipSeconds: 10,
      onSilence,
      vad: vads().open,
    });
    for (let i = 0; i < AUTO_END_SILENCE_SECONDS / 10 - 1; i++) f.push(quiet(10));
    await settle();
    expect(onSilence).not.toHaveBeenCalled();
    f.push(quiet(10));
    f.push(quiet(10));
    f.push(quiet(10));
    await settle();
    expect(onSilence).toHaveBeenCalledTimes(1);
  });

  it('loud noise that is not speech does not hold the meeting open', async () => {
    const f = feed();
    const onSilence = vi.fn();
    await startMeetingCapture({ system: f.src }, () => {}, {
      clipSeconds: 10,
      onSilence,
      vad: vads().open,
    });
    for (let i = 0; i < AUTO_END_SILENCE_SECONDS / 10; i++) f.push(noise(16000 * 10));
    await settle();
    expect(onSilence).toHaveBeenCalledTimes(1);
  });

  it('speech resets the window', async () => {
    const f = feed();
    const onSilence = vi.fn();
    await startMeetingCapture({ system: f.src }, () => {}, {
      clipSeconds: 10,
      onSilence,
      vad: vads().open,
    });
    for (let i = 0; i < 25; i++) f.push(quiet(10));
    f.push(speech(16000 * 10));
    for (let i = 0; i < 25; i++) f.push(quiet(10));
    await settle();
    expect(onSilence).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) f.push(quiet(10));
    await settle();
    expect(onSilence).toHaveBeenCalledTimes(1);
  });

  it('a mic-only meeting watches the mic; time paused does not count', async () => {
    const mic = createFakeMic();
    useMicCapture(mic);
    const onSilence = vi.fn();
    const capture = await startMeetingCapture({ mic: true }, () => {}, {
      clipSeconds: 10,
      onSilence,
      vad: vads().open,
    });
    for (let i = 0; i < 20; i++) mic.emit(quiet(10));
    capture.setPaused(true);
    for (let i = 0; i < 40; i++) mic.emit(quiet(10));
    await settle();
    expect(onSilence).not.toHaveBeenCalled();
    capture.setPaused(false);
    for (let i = 0; i < 10; i++) mic.emit(quiet(10));
    await settle();
    expect(onSilence).toHaveBeenCalledTimes(1);
    useMicCapture(null);
  });
});
