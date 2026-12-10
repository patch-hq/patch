// The direct call's speech detection on the REAL Silero model (spec/07 § Direct
// calls): the wire's stepper and VAD segmenter driving onnxruntime-node over
// noise and over speech. Skipped only when the model file is not in this
// checkout (`models/` is fetched, not committed; CI fetches it).

import { describe, expect, test } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSileroStepper, SILERO_WINDOW } from '@patch/wire/silero-vad';
import { createVadSegmenter } from '@patch/wire/vad-segmenter';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const MODEL = join(REPO_ROOT, 'models', 'vad', 'silero_vad.onnx');
const SPEECH_WAV = join(REPO_ROOT, 'models', 'kokoro', 'samples', 'af_heart_0.wav');

function loadWav(path: string): { sr: number; samples: Int16Array } {
  const buf = readFileSync(path);
  const sr = buf.readUInt32LE(24);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const len = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      const raw = buf.subarray(off + 8, off + 8 + len);
      return {
        sr,
        samples: Int16Array.from(
          new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)),
        ),
      };
    }
    off += 8 + len;
  }
  throw new Error('no data chunk');
}

/** Linear resample to 16 kHz. */
function to16k(samples: Int16Array, sr: number): Int16Array {
  if (sr === 16000) return samples;
  const out = new Int16Array(Math.floor((samples.length * 16000) / sr));
  for (let i = 0; i < out.length; i++) {
    const t = (i * sr) / 16000;
    const a = samples[Math.floor(t)] ?? 0;
    const b = samples[Math.min(samples.length - 1, Math.floor(t) + 1)] ?? 0;
    out[i] = Math.round(a + (b - a) * (t - Math.floor(t)));
  }
  return out;
}

/** Deterministic white noise, `rms` in int16 units. */
function noise(samples: number, rms: number): Int16Array {
  let x = 12345;
  const rand = (): number => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 32 - 0.5;
  };
  return Int16Array.from({ length: samples }, () => Math.round(rand() * rms * Math.sqrt(12)));
}

async function detect(pcm: Int16Array): Promise<{ utterances: number; maxProb: number }> {
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(MODEL);
  const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
  const stepper = createSileroStepper(async (input, state) => {
    const out = await session.run({
      input: new ort.Tensor('float32', input, [1, input.length]),
      state: new ort.Tensor('float32', state, [2, 1, 128]),
      sr,
    });
    return {
      probability: (out['output']!.data as Float32Array)[0]!,
      state: Float32Array.from(out['stateN']!.data as Float32Array),
    };
  });
  const seg = createVadSegmenter({
    onPause: (_pcm, seq) => {
      if (seg.cut(seq)) utterances++;
    },
  });
  let utterances = 0;
  let maxProb = 0;
  for (let i = 0; i + SILERO_WINDOW <= pcm.length; i += SILERO_WINDOW) {
    const w = pcm.slice(i, i + SILERO_WINDOW);
    const p = await stepper.probability(w);
    maxProb = Math.max(maxProb, p);
    seg.push(w, p);
  }
  return { utterances, maxProb };
}

describe.runIf(existsSync(MODEL) && existsSync(SPEECH_WAV))(
  'direct call speech detection, real Silero',
  () => {
    const quiet = (seconds: number): Int16Array => new Int16Array(16000 * seconds);

    test('silence and steady background noise, quiet or loud, are not speech', async () => {
      for (const rms of [0, 30, 300, 2000]) {
        const pcm = rms === 0 ? quiet(6) : noise(16000 * 6, rms);
        const r = await detect(pcm);
        expect(r.utterances, `noise rms ${rms}`).toBe(0);
        expect(r.maxProb, `noise rms ${rms}`).toBeLessThan(0.5);
      }
    }, 60_000);

    test('speech between silences is one utterance', async () => {
      const { sr, samples } = loadWav(SPEECH_WAV);
      const speech = to16k(samples, sr);
      const pcm = new Int16Array(16000 * 2 + speech.length + 16000 * 2);
      pcm.set(speech, 16000 * 2);
      const r = await detect(pcm);
      expect(r.maxProb).toBeGreaterThan(0.9);
      expect(r.utterances).toBe(1);
    }, 60_000);
  },
);
