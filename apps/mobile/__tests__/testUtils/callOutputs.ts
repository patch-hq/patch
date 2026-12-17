// What Android tells the app about a call's audio, for the tests that mock the
// voice service bridge (src/lib/voiceAudioService.ts): once a call is registered
// Android reports its outputs (a test that wants a call Android has not reported
// on starts it with `mockImplementationOnce`).
import { vi } from 'vitest';
import type { CallOutputs } from '../../src/stores/voiceStore';

export const EARPIECE: CallOutputs = {
  outputs: [{ id: 'e', name: 'Earpiece', kind: 'earpiece' }],
  current: 'e',
};

export const android = {
  handler: undefined as ((outputs: CallOutputs) => void) | undefined,
  report(outputs: CallOutputs = EARPIECE): void {
    this.handler?.(outputs);
  },
};

/** The bridge's outputs half, to spread into a `vi.mock` of the voice service module. */
export const voiceAudioServiceFake = {
  startVoiceAudioService: vi.fn(async (): Promise<void> => android.report()),
  onCallOutputs: vi.fn((handler: (outputs: CallOutputs) => void) => {
    android.handler = handler;
    return () => {
      android.handler = undefined;
    };
  }),
  selectOutput: vi.fn(async () => undefined),
};
