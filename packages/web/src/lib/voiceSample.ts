// Record a voice sample for a voice profile (spec/16 § Who is speaking): a few
// seconds from the microphone as 16 kHz PCM16, base64, the form the host turns
// into a voiceprint.

import { subscribeMic } from './micCapture.js';
import { MIC_SAMPLE_RATE } from './pcmDownsample.js';

/** Long enough for a steady voiceprint; short enough to read one sentence twice. */
export const VOICE_SAMPLE_SECONDS = 8;

export interface VoiceSampleRecording {
  /** Resolves with the sample once `seconds` have passed or `stop()` is called. */
  done: Promise<string>;
  stop: () => void;
}

/** Start recording. Rejects (through `done`) when the microphone cannot be opened. */
export function recordVoiceSample(
  seconds = VOICE_SAMPLE_SECONDS,
  onProgress?: (elapsed: number) => void,
): VoiceSampleRecording {
  let stop: () => void = () => {};
  const done = new Promise<string>((resolve, reject) => {
    const chunks: Int16Array[] = [];
    let samples = 0;
    let unsubscribe: (() => void) | undefined;
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      unsubscribe?.();
      const pcm = new Int16Array(samples);
      let at = 0;
      for (const c of chunks) {
        pcm.set(c, at);
        at += c.length;
      }
      resolve(pcm16ToBase64(pcm));
    };
    stop = finish;
    subscribeMic({
      onFrame: ({ pcm }) => {
        if (finished) return;
        chunks.push(pcm);
        samples += pcm.length;
        onProgress?.(samples / MIC_SAMPLE_RATE);
        if (samples >= seconds * MIC_SAMPLE_RATE) finish();
      },
      onError: reject,
    }).then((unsub) => {
      unsubscribe = unsub;
      if (finished) unsub();
    }, reject);
  });
  return { done, stop: () => stop() };
}

export function pcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
