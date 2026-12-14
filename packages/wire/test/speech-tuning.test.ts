import { describe, expect, it } from 'vitest';
import { speechTuningIsCustom } from '../src/silero-vad.js';

describe('speechTuningIsCustom', () => {
  it('is false until a threshold or timing is set', () => {
    expect(speechTuningIsCustom({})).toBe(false);
    expect(speechTuningIsCustom({ directCallMinSpeechMs: undefined })).toBe(false);
  });

  it('is true once any of them is set', () => {
    expect(speechTuningIsCustom({ sttNoSpeechThreshold: 0.4 })).toBe(true);
    expect(speechTuningIsCustom({ sttLogprobThreshold: -0.8 })).toBe(true);
    expect(speechTuningIsCustom({ directCallTurnEndQuietMs: 5000 })).toBe(true);
    expect(speechTuningIsCustom({ directCallPauseMs: 500 })).toBe(true);
    expect(speechTuningIsCustom({ directCallTurnEndQuietEnabled: false })).toBe(true);
  });
});
