// A meeting can run while dictation is on: both listen through the page's one
// Silero worker, each on its own stream, so neither disturbs the other's state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSileroStreams,
  SILERO_CONTEXT,
  SILERO_STATE_SIZE,
  type SileroStreams,
} from '@patch/wire/silero-vad';
import type { DirectVad } from '@patch/wire/direct-call-runtime';
import { startMeetingCapture } from '../lib/meetingCapture.js';
import { startDictationMode } from '../lib/dictationMode.js';
import type { VoiceRecording } from '../lib/voiceRecorder.js';
import { useMicCapture } from '../lib/micCapture.js';
import { createFakeMic, type FakeMic } from './helpers/fakeMic.js';

const W = 512;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** The page's worker: one model with real per-stream state, handing out streams like `loadSileroVad`. */
function sharedWorker() {
  // Each window's marker (first sample: 9 is speech) and how many windows its stream had seen.
  const log: Array<{ marker: number; count: number }> = [];
  const streams: SileroStreams = createSileroStreams(async (input, state) => {
    await new Promise((r) => setTimeout(r, 0));
    const marker = Math.round((input[SILERO_CONTEXT] ?? 0) * 32768);
    log.push({ marker, count: state[0] ?? 0 });
    const next = new Float32Array(SILERO_STATE_SIZE);
    next[0] = (state[0] ?? 0) + 1;
    return { probability: marker === 9 ? 0.95 : 0.02, state: next };
  });
  let n = 0;
  return {
    log,
    open: async (): Promise<DirectVad> => {
      const s = n++;
      return {
        label: 'Silero VAD',
        probability: (w) => streams.probability(s, w),
        reset: () => streams.reset(s),
        close: () => streams.close(s),
      };
    },
  };
}

describe('a meeting running alongside dictation', () => {
  let mic: FakeMic;
  beforeEach(() => {
    mic = createFakeMic();
    useMicCapture(mic);
  });
  afterEach(() => useMicCapture(null));

  it('both hear their own speech; neither one’s state or reset reaches the other', async () => {
    const worker = sharedWorker();
    const clips: Array<[string, string]> = [];
    let system: ((p: Int16Array) => void) | null = null;
    const meeting = await startMeetingCapture(
      { mic: true, system: { subscribe: (cb) => ((system = cb), () => {}), stop: () => {} } },
      (s, w) => clips.push([s, w]),
      { clipSeconds: 1, vad: worker.open },
    );

    // Dictation starts part-way through the meeting: its stream is opened and reset then.
    let pcm: ((p: Int16Array) => void) | null = null;
    const rec: VoiceRecording = {
      onLevel: () => {},
      onPcm: (cb) => void (pcm = cb),
      stop: async () => new Blob(),
      cancel: vi.fn(),
    };
    const texts: string[] = [];
    const dictation = startDictationMode(
      {
        vad: worker.open,
        recorderFactory: async () => rec,
        transcribe: async () => ({ transcript: 'hello' }),
        segmenter: { silenceMs: 400 },
      },
      {
        onText: (t) => texts.push(t),
        onBusy: () => {},
        onError: (m) => {
          throw new Error(m);
        },
      },
    );
    await dictation.ready;

    const speech = (n: number): Int16Array => new Int16Array(n).fill(9);
    const quiet = (n: number): Int16Array => new Int16Array(n);
    // Interleaved: the far end speaks for a second while the user dictates.
    for (let i = 0; i < 4; i++) {
      system!(speech(4000));
      pcm!(speech(4000));
      await settle();
    }
    pcm!(quiet(16000));
    system!(quiet(16000));
    mic.emit(quiet(16000));
    await settle();
    await settle();
    await meeting.stop();
    dictation.stop();
    await settle();
    await settle();

    // The far end's speech went up; the silent mic did not.
    expect(clips.map(([s]) => s)).toEqual(['system']);
    // Dictation heard its own utterance.
    expect(texts).toEqual(['hello']);
    // Both streams really ran on the one model.
    expect(worker.log.length).toBeGreaterThan(100);
  });

  it('numbers each stream’s windows without a gap, whoever else is listening', async () => {
    const worker = sharedWorker();
    const a = await worker.open();
    const b = await worker.open();
    const marks: Record<string, number[]> = { a: [], b: [] };
    const win = (v: number): Int16Array => new Int16Array(W).fill(v);
    const feed = async (vad: DirectVad, v: number, resetAt?: number): Promise<void> => {
      for (let i = 0; i < 10; i++) {
        if (i === resetAt) vad.reset();
        await vad.probability(win(v));
      }
    };
    await Promise.all([feed(a, 1), feed(b, 2, 5)]);
    for (const e of worker.log) (e.marker === 1 ? marks.a : marks.b)!.push(e.count);
    expect(marks.a).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // b was reset part-way: its own count restarts, a's never does.
    expect(marks.b).toEqual([0, 1, 2, 3, 4, 0, 1, 2, 3, 4]);
  });
});
