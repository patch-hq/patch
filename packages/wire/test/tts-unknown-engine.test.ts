import { describe, expect, it } from 'vitest';
import { HostTtsVoices } from '../src/tts.js';

describe('HostTtsVoices', () => {
  it('drops an engine it does not know and keeps the rest', () => {
    const out = HostTtsVoices.parse({
      kokoro: { voices: [{ id: 'a', name: 'A' }] },
      futureengine: { voices: [] },
    });
    expect(Object.keys(out)).toEqual(['kokoro']);
  });

  it('still rejects a malformed list for a known engine', () => {
    expect(HostTtsVoices.safeParse({ kokoro: { voices: 'x' } }).success).toBe(false);
  });
});
