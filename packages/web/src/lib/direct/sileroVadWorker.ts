// Silero VAD in a Web Worker (spec/07 § Direct calls → who is speaking): the
// model run by onnxruntime-web, off the page's main thread, one thread so the
// page needs no cross-origin isolation (see smartTurnWorker.ts). A window is 32 ms
// of audio and takes a millisecond or two to judge. The context and recurrent
// state between windows are `createSileroStepper`'s, as on every surface.

import * as ort from 'onnxruntime-web/wasm';
import { createSileroStreams, type SileroStreams } from '@patch/wire/silero-vad';

type In =
  | { t: 'load'; model: ArrayBuffer; wasm: { mjs: string; wasm: string } }
  | { t: 'run'; id: number; s: number; window: Int16Array }
  | { t: 'reset'; s: number }
  | { t: 'close'; s: number };

// One model, many streams (`s`): a call, dictation and a meeting's lanes can run
// together, each with its own context and recurrent state.
let streams: SileroStreams | null = null;

self.onmessage = async (e: MessageEvent<In>): Promise<void> => {
  const m = e.data;
  if (m.t === 'load') {
    try {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = m.wasm;
      const session = await ort.InferenceSession.create(new Uint8Array(m.model), {
        executionProviders: ['wasm'],
      });
      const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
      streams = createSileroStreams(async (input, state) => {
        const out = await session.run({
          input: new ort.Tensor('float32', input, [1, input.length]),
          state: new ort.Tensor('float32', state, [2, 1, 128]),
          sr,
        });
        const p = (out['output']?.data as Float32Array | undefined)?.[0];
        const next = out['stateN']?.data as Float32Array | undefined;
        if (typeof p !== 'number') throw new Error('the model returned no probability');
        if (!next) throw new Error('the model returned no state');
        return { probability: p, state: Float32Array.from(next) };
      });
      self.postMessage({ t: 'ready' });
    } catch (err) {
      self.postMessage({
        t: 'error',
        message: `the model would not load: ${(err as Error).message}`,
      });
    }
    return;
  }
  if (m.t === 'reset') {
    streams?.reset(m.s);
    return;
  }
  if (m.t === 'close') {
    streams?.close(m.s);
    return;
  }
  try {
    if (!streams) throw new Error('the model is not loaded');
    self.postMessage({ t: 'p', id: m.id, p: await streams.probability(m.s, m.window) });
  } catch (err) {
    self.postMessage({ t: 'error', id: m.id, message: (err as Error).message });
  }
};
