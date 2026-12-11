// Silero VAD on this device, for a direct call (spec/07 § Direct calls). The
// model is the one the Patch server serves with this app (`SILERO_VAD_MODEL`),
// checked against its pinned checksum before it is loaded. Loaded once per page.
//
// NO FALLBACK: a model that is missing, does not match, or will not load fails
// the call's listening with the reason, naming Silero VAD; no other rule decides
// what is speech.

import type { DirectVad } from '@patch/wire/direct-call-runtime';
import { SILERO_VAD_LABEL, SILERO_VAD_MODEL } from '@patch/wire/silero-vad';
import wasmMjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmBin from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The model's bytes, checked. */
export async function fetchSileroModel(fetchImpl: typeof fetch = fetch): Promise<ArrayBuffer> {
  const res = await fetchImpl(SILERO_VAD_MODEL.path);
  if (!res.ok) {
    throw new Error(
      `the server has no Silero VAD model (${SILERO_VAD_MODEL.path}: HTTP ${res.status})`,
    );
  }
  const bytes = await res.arrayBuffer();
  if ((await sha256Hex(bytes)) !== SILERO_VAD_MODEL.sha256) {
    throw new Error(`the server's Silero VAD model does not match its pinned checksum`);
  }
  return bytes;
}

/** Silero VAD running in one worker; each `open()` is its own stream on it. */
export interface SileroWorker {
  open(): DirectVad;
}

/** Silero VAD running `model` in its worker. */
export function startSileroVad(model: ArrayBuffer): Promise<SileroWorker> {
  const worker = new Worker(new URL('./sileroVadWorker.ts', import.meta.url), { type: 'module' });
  const waiting = new Map<number, { ok(p: number): void; bad(e: Error): void }>();
  let nextId = 0;
  let nextStream = 0;
  return new Promise((resolve, reject) => {
    let ready = false;
    worker.onmessage = (
      e: MessageEvent<{ t: string; id?: number; p?: number; message?: string }>,
    ) => {
      const m = e.data;
      if (m.t === 'ready') {
        ready = true;
        resolve({
          open() {
            const s = nextStream++;
            return {
              label: SILERO_VAD_LABEL,
              probability(window) {
                return new Promise((ok, bad) => {
                  const id = nextId++;
                  waiting.set(id, { ok, bad });
                  worker.postMessage({ t: 'run', id, s, window });
                });
              },
              reset() {
                worker.postMessage({ t: 'reset', s });
              },
              close() {
                worker.postMessage({ t: 'close', s });
              },
            };
          },
        });
        return;
      }
      if (m.t === 'error' && m.id === undefined) {
        const err = new Error(m.message);
        if (!ready) reject(err);
        for (const w of waiting.values()) w.bad(err);
        waiting.clear();
        return;
      }
      const w = m.id !== undefined ? waiting.get(m.id) : undefined;
      if (!w) return;
      waiting.delete(m.id!);
      if (m.t === 'p' && m.p !== undefined) w.ok(m.p);
      else w.bad(new Error(m.message ?? 'the speech check failed'));
    };
    worker.onerror = (e) => {
      const err = new Error(`the Silero VAD worker stopped: ${e.message}`);
      if (!ready) reject(err);
      for (const w of waiting.values()) w.bad(err);
      waiting.clear();
    };
    worker.postMessage({ t: 'load', model, wasm: { mjs: wasmMjs, wasm: wasmBin } }, [model]);
  });
}

let loading: Promise<SileroWorker> | null = null;

/**
 * A Silero VAD stream of its own on the page's one worker (loaded once; a failed
 * load is retried on the next call). Streams do not share state, so a call,
 * dictation and a meeting can listen at the same time.
 */
export async function loadSileroVad(): Promise<DirectVad> {
  loading ??= fetchSileroModel()
    .then(startSileroVad)
    .catch((err: Error) => {
      loading = null;
      throw err;
    });
  return (await loading).open();
}
