// Live microphone level (0..1) for the dictation level bar. Fed from every
// native mic frame (lib/voiceMic.ts), so the bar follows the voice whichever
// dictation engine is running. The level rises quickly and falls slowly (a
// peak-meter envelope) so the bar reads as live without flickering.

import { createDeviceStore } from '@patch/client';

const ATTACK = 0.6;
const RELEASE = 0.15;
// The mic runs without automatic gain, so a voice close up and one across the
// room differ by 30 dB or more. A decibel scale shows both; a linear one
// leaves the distant voice as a flat line.
const FLOOR_DB = -60;
const CEILING_DB = -15;

/** Loudness of one PCM16 frame, 0 at the floor up to 1 at the ceiling. */
export function pcmLevel(pcm: Int16Array): number {
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i]! / 32768;
    sumSq += v * v;
  }
  if (sumSq === 0) return 0;
  const db = 10 * Math.log10(sumSq / pcm.length);
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));
}

interface MicLevelState {
  level: number;
  push(pcm: Int16Array): void;
  reset(): void;
}

export const useMicLevelStore = createDeviceStore<MicLevelState>(
  'the microphone level of this device right now',
  (set, get) => ({
    level: 0,
    push(pcm) {
      const prev = get().level;
      const next = pcmLevel(pcm);
      set({ level: prev + (next - prev) * (next > prev ? ATTACK : RELEASE) });
    },
    reset() {
      set({ level: 0 });
    },
  }),
);
