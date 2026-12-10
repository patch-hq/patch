import { describe, expect, it, vi } from 'vitest';
import { startDictationMode } from '../lib/dictationMode.js';
import { pcm16ToWavBlob } from '../lib/pcmWav.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import type { DirectVad } from '@patch/wire/direct-call-runtime';

/** A fake Silero VAD: a window that starts with a non-zero sample is speech. Loudness is not its business. */
const fakeVad: DirectVad = {
  label: 'Silero VAD',
  probability: async (w) => ((w[0] ?? 0) !== 0 ? 0.9 : 0.1),
  reset: () => undefined,
};
const base = { vad: async () => fakeVad, segmenter: { silenceMs: 3000 } };

const FRAME = 640;
const speech = (): Int16Array => new Int16Array(FRAME).fill(6000);
const quiet = (): Int16Array => new Int16Array(FRAME);

const flush = () => new Promise((r) => setTimeout(r, 0));

function fakeRecorder() {
  let pcmCb: ((p: Int16Array) => void) | null = null;
  const cancel = vi.fn();
  const rec: VoiceRecording = {
    onLevel: () => {},
    onPcm: (cb) => {
      pcmCb = cb;
    },
    stop: async () => new Blob(),
    cancel,
  };
  return {
    factory: async () => rec,
    cancel,
    async feed(frame: () => Int16Array, ms: number) {
      for (let t = 0; t < ms; t += 40) pcmCb!(frame());
      await flush();
    },
  };
}

describe('dictation mode', () => {
  it('opens a live preview per utterance, feeds it, and closes it when the utterance ends', async () => {
    const r = fakeRecorder();
    const partials: string[] = [];
    const stops: number[] = [];
    let pcb: { onPartial(t: string): void } | null = null;
    let pushed = 0;
    const openPreview = vi.fn((c) => {
      pcb = c;
      return {
        push: () => void pushed++,
        finish: async () => '',
        stop: () => void stops.push(1),
      };
    });
    const mode = startDictationMode(
      {
        ...base,
        recorderFactory: r.factory,
        transcribe: async () => ({ transcript: 'hi' }),
        openPreview,
      },
      {
        onText: () => {},
        onBusy: () => {},
        onPartial: (t) => partials.push(t),
        onError: (m) => {
          throw new Error(m);
        },
      },
    );
    await mode.ready;
    await r.feed(speech, 800);
    expect(openPreview).toHaveBeenCalledOnce();
    expect(pushed).toBeGreaterThan(0);
    pcb!.onPartial('hel');
    expect(partials).toEqual(['hel']);
    await r.feed(quiet, 3200);
    await flush();
    expect(stops).toEqual([1]);
    expect(partials.at(-1)).toBe('');
    await r.feed(speech, 800);
    expect(openPreview).toHaveBeenCalledTimes(2);
    mode.stop();
  });

  it('sends what the host returns as it is: the engine, not the words, decides what is speech', async () => {
    const r = fakeRecorder();
    const texts: string[] = [];
    const transcribe = vi.fn(async () => ({ transcript: ' Thank you. ' }));
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe },
      {
        onText: (t) => texts.push(t),
        onBusy: () => {},
        onError: (m) => {
          throw new Error(m);
        },
      },
    );
    await mode.ready;
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    await flush();
    expect(transcribe).toHaveBeenCalledOnce();
    expect(texts).toEqual(['Thank you.']);
    mode.stop();
  });

  it('sends each utterance as its own text and keeps listening', async () => {
    const r = fakeRecorder();
    const texts: string[] = [];
    const transcribe = vi.fn(async () => ({
      transcript: ` hello ${transcribe.mock.calls.length} `,
    }));
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe },
      {
        onText: (t) => texts.push(t),
        onBusy: () => {},
        onError: (m) => {
          throw new Error(m);
        },
      },
    );
    await mode.ready;
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    await flush();
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    await flush();
    expect(texts).toEqual(['hello 1', 'hello 2']);
    expect(r.cancel).not.toHaveBeenCalled();
    mode.stop();
    expect(r.cancel).toHaveBeenCalledOnce();
  });

  it('stop() sends the speech still being said, and cancel() drops it', async () => {
    for (const keep of [true, false]) {
      const r = fakeRecorder();
      const texts: string[] = [];
      const transcribe = vi.fn(async () => ({ transcript: ' still talking ' }));
      const mode = startDictationMode(
        { ...base, recorderFactory: r.factory, transcribe },
        { onText: (t) => texts.push(t), onBusy: () => {}, onError: () => {} },
      );
      await mode.ready;
      await r.feed(speech, 800);
      if (keep) mode.stop();
      else mode.cancel();
      await flush();
      expect(r.cancel).toHaveBeenCalledOnce();
      expect(texts).toEqual(keep ? ['still talking'] : []);
    }
  });

  it('stop() still delivers an utterance already being transcribed', async () => {
    const r = fakeRecorder();
    const texts: string[] = [];
    const transcribe = vi.fn(async () => ({ transcript: ' hello there ' }));
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe },
      { onText: (t) => texts.push(t), onBusy: () => {}, onError: () => {} },
    );
    await mode.ready;
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    mode.stop();
    await flush();
    expect(texts).toEqual(['hello there']);
  });

  it('uploads a wav of the utterance', async () => {
    const r = fakeRecorder();
    const transcribe = vi.fn(async (_c: Blob) => ({ transcript: 'x' }));
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe },
      { onText: () => {}, onBusy: () => {}, onError: () => {} },
    );
    await mode.ready;
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    await flush();
    expect(transcribe.mock.calls[0]![0].type).toBe('audio/wav');
  });

  it('does not send a silent transcript', async () => {
    const r = fakeRecorder();
    const onText = vi.fn();
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe: async () => ({ transcript: '  ' }) },
      { onText, onBusy: () => {}, onError: () => {} },
    );
    await mode.ready;
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    await flush();
    expect(onText).not.toHaveBeenCalled();
  });

  it('reports a transcription failure and keeps going', async () => {
    const r = fakeRecorder();
    const onError = vi.fn();
    const onText = vi.fn();
    let n = 0;
    const mode = startDictationMode(
      {
        ...base,
        recorderFactory: r.factory,
        transcribe: async () => {
          if (n++ === 0) throw new Error('boom');
          return { transcript: 'all good' };
        },
      },
      { onText, onBusy: () => {}, onError },
    );
    await mode.ready;
    for (let i = 0; i < 2; i++) {
      await r.feed(speech, 800);
      await r.feed(quiet, 3200);
      await flush();
    }
    expect(onError).toHaveBeenCalledWith('voice transcription failed: boom');
    expect(onText).toHaveBeenCalledWith('all good');
  });

  it('rejects ready when the mic cannot open', async () => {
    const mode = startDictationMode(
      {
        ...base,
        recorderFactory: async () => {
          throw new Error('denied');
        },
        transcribe: async () => ({ transcript: '' }),
      },
      { onText: () => {}, onBusy: () => {}, onError: () => {} },
    );
    await expect(mode.ready).rejects.toThrow('denied');
  });

  it('closes a mic that opened after stop()', async () => {
    const r = fakeRecorder();
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe: async () => ({ transcript: '' }) },
      { onText: () => {}, onBusy: () => {}, onError: () => {} },
    );
    mode.stop();
    await mode.ready;
    expect(r.cancel).toHaveBeenCalled();
  });

  it("what is speech is Silero VAD's call: loud audio it does not call speech is never sent", async () => {
    const r = fakeRecorder();
    const transcribe = vi.fn(async () => ({ transcript: 'Thank you.' }));
    const mode = startDictationMode(
      {
        ...base,
        vad: async () => ({ ...fakeVad, probability: async () => 0.05 }),
        recorderFactory: r.factory,
        transcribe,
      },
      { onText: () => {}, onBusy: () => {}, onError: () => {} },
    );
    await mode.ready;
    await r.feed(speech, 1600);
    await r.feed(quiet, 3200);
    mode.stop();
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('quiet audio Silero VAD calls speech is sent: there is no loudness rule', async () => {
    const r = fakeRecorder();
    const transcribe = vi.fn(async () => ({ transcript: 'soft words' }));
    const texts: string[] = [];
    const mode = startDictationMode(
      { ...base, recorderFactory: r.factory, transcribe },
      { onText: (t) => texts.push(t), onBusy: () => {}, onError: () => {} },
    );
    await mode.ready;
    await r.feed(() => new Int16Array(FRAME).fill(3), 800);
    await r.feed(quiet, 3200);
    await flush();
    expect(texts).toEqual(['soft words']);
  });

  it('uses the direct call settings it is given', async () => {
    const r = fakeRecorder();
    const seen: number[] = [];
    const strict: DirectVad = { ...fakeVad, probability: async () => 0.9 };
    const transcribe = vi.fn(async () => ({ transcript: 'x' }));
    const mode = startDictationMode(
      {
        ...base,
        vad: async () => strict,
        // The model is sure, but the threshold sits above it.
        segmenter: { silenceMs: 3000, threshold: 0.95, minSpeechMs: 200 },
        recorderFactory: r.factory,
        transcribe,
      },
      { onText: () => seen.push(1), onBusy: () => {}, onError: () => {} },
    );
    await mode.ready;
    await r.feed(speech, 800);
    await r.feed(quiet, 3200);
    expect(transcribe).not.toHaveBeenCalled();
    mode.stop();
  });

  it('a VAD that will not load is reported naming Silero VAD', async () => {
    const r = fakeRecorder();
    const errors: string[] = [];
    const mode = startDictationMode(
      {
        ...base,
        vad: () => Promise.reject(new Error('the server has no Silero VAD model')),
        recorderFactory: r.factory,
        transcribe: async () => ({ transcript: 'x' }),
      },
      { onText: () => {}, onBusy: () => {}, onError: (m) => errors.push(m) },
    );
    await mode.ready;
    await r.feed(speech, 800);
    expect(errors).toEqual([
      'voice dictation: Silero VAD failed — the server has no Silero VAD model',
    ]);
    mode.stop();
  });

  it('encodes a 16k mono wav', () => {
    expect(pcm16ToWavBlob(new Int16Array(100)).size).toBe(244);
  });

  describe('turn detection', () => {
    function withTurnCheck(answer: (n: number) => Promise<{ probability: number }>) {
      const r = fakeRecorder();
      const texts: string[] = [];
      const errors: string[] = [];
      const turnCheck = vi.fn(async (_c: Blob) => answer(turnCheck.mock.calls.length));
      const transcribe = vi.fn(async () => ({
        transcript: `said ${transcribe.mock.calls.length}`,
      }));
      const mode = startDictationMode(
        {
          ...base,
          recorderFactory: r.factory,
          transcribe,
          turnCheck,
          segmenter: { silenceMs: 10_000 },
        },
        { onText: (t) => texts.push(t), onBusy: () => {}, onError: (m) => errors.push(m) },
      );
      return { r, mode, texts, errors, turnCheck, transcribe };
    }

    it('sends at a short pause once the model says the turn is finished', async () => {
      const t = withTurnCheck(async () => ({ probability: 0.9 }));
      await t.mode.ready;
      await t.r.feed(speech, 800);
      await t.r.feed(quiet, 760);
      await flush();
      await flush();
      expect(t.turnCheck).toHaveBeenCalledOnce();
      expect(t.turnCheck.mock.calls[0]![0].type).toBe('audio/wav');
      expect(t.texts).toEqual(['said 1']);
    });

    it('keeps listening through a pause the model calls unfinished, and sends the whole thing later', async () => {
      const t = withTurnCheck(async (n) => ({ probability: n === 1 ? 0.1 : 0.95 }));
      await t.mode.ready;
      await t.r.feed(speech, 800);
      await t.r.feed(quiet, 1500);
      await flush();
      expect(t.texts).toEqual([]);
      await t.r.feed(speech, 800);
      await t.r.feed(quiet, 760);
      await flush();
      await flush();
      expect(t.turnCheck).toHaveBeenCalledTimes(2);
      expect(t.transcribe).toHaveBeenCalledOnce();
      expect(t.texts).toEqual(['said 1']);
    });

    it('a finished verdict that lands after speech resumed does not cut the sentence', async () => {
      let release: (v: { probability: number }) => void = () => {};
      const t = withTurnCheck((n) =>
        n === 1
          ? new Promise((r) => {
              release = r;
            })
          : Promise.resolve({ probability: 0.2 }),
      );
      await t.mode.ready;
      await t.r.feed(speech, 800);
      await t.r.feed(quiet, 760);
      await t.r.feed(speech, 400);
      release({ probability: 0.99 });
      await flush();
      expect(t.transcribe).not.toHaveBeenCalled();
    });

    it('a failed check is shown, and the long silence still sends', async () => {
      const t = withTurnCheck(async () => {
        throw new Error('the host did not answer the turn check');
      });
      await t.mode.ready;
      await t.r.feed(speech, 800);
      await t.r.feed(quiet, 760);
      await flush();
      expect(t.errors).toEqual(['voice turn check failed: the host did not answer the turn check']);
      await t.r.feed(quiet, 10_000);
      await flush();
      expect(t.texts).toEqual(['said 1']);
    });
  });
});
